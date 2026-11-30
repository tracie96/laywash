import { getAdminLocationScope, requireActiveUser } from '@/lib/apiAuth';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false
  }
});

export async function GET(request: NextRequest) {
  try {
    const auth = await requireActiveUser(request, supabaseAdmin);
    if (auth.error) return auth.error;
    
    const { location: adminLocation, adminIds: locationAdminIds } = await getAdminLocationScope(supabaseAdmin, auth.user);

    // Fetch car washers from the car_washer_profiles table and join with users
    // Filter by location using assigned_location field
    let query = supabaseAdmin
      .from('car_washer_profiles')
      .select(`
        user_id,
        assigned_admin_id,
        address,
        total_earnings,
        is_available,
        assigned_location,
        next_of_kin,
        picture_url,
        users!user_id (
          id,
          name,
          email,
          phone,
          role,
          is_active,
          created_at,
          updated_at
        )
      `)
      .eq('users.role', 'car_washer')
      .order('created_at', { ascending: false, referencedTable: 'users' });
    
    // Filter by location if not super admin and location is available
    if (adminLocation) {
      query = query.eq('assigned_location', adminLocation);
    } else if (locationAdminIds) {
      query = query.in('assigned_admin_id', locationAdminIds);
    }

    const { data: washers, error } = await query;

    if (error) {
      console.error('Error fetching washers:', error);
      return NextResponse.json(
        { success: false, error: 'Failed to fetch washers' },
        { status: 500 }
      );
    }

    // Fetch assigned admin names
    const adminIds = washers
      ?.map(w => w.assigned_admin_id)
      .filter(Boolean) || [];

    const { data: admins } = await supabaseAdmin
      .from('users')
      .select('id, name')
      .in('id', adminIds)
      .eq('role', 'admin');

    const adminMap = new Map(admins?.map(admin => [admin.id, admin.name]) || []);

    // Fetch check-in statistics for each washer
    const washerIds = washers?.map(w => w.user_id) || [];
    let checkInStatsQuery = supabaseAdmin
      .from('car_check_ins')
      .select('assigned_washer_id, status, updated_at')
      .in('assigned_washer_id', washerIds);
    
    // Filter check-in stats by location (through assigned_admin_id)
    if (locationAdminIds) {
      checkInStatsQuery = checkInStatsQuery.in('assigned_admin_id', locationAdminIds);
    }
    
    const { data: checkInStats } = await checkInStatsQuery;

    // Calculate stats for each washer
    const washerStats = new Map();
    checkInStats?.forEach(checkIn => {
      const washerId = checkIn.assigned_washer_id;
      if (!washerStats.has(washerId)) {
        washerStats.set(washerId, {
          totalCheckIns: 0,
          completedCheckIns: 0,
          lastActive: null
        });
      }
      
      const stats = washerStats.get(washerId);
      stats.totalCheckIns += 1;
      
      if (checkIn.status === 'completed') {
        stats.completedCheckIns += 1;
      }
      
      // Track most recent activity
      const updateTime = new Date(checkIn.updated_at);
      if (!stats.lastActive || updateTime > stats.lastActive) {
        stats.lastActive = updateTime;
      }
    });

    // Transform the data to match the frontend interface
    const transformedWashers = washers?.map(washer => {
      const user = Array.isArray(washer.users) ? washer.users[0] : washer.users;
      const stats = washerStats.get(washer.user_id) || { totalCheckIns: 0, completedCheckIns: 0, lastActive: null };
      const assignedAdminName = washer.assigned_admin_id ? adminMap.get(washer.assigned_admin_id) || 'Unassigned' : 'Unassigned';
      return {
        id: washer.user_id,
        name: user?.name || 'Unknown',
        email: user?.email || 'Unknown',
        phone: user?.phone || 'Unknown',
        address: washer.address || "Not specified",
        totalEarnings: parseFloat(washer.total_earnings || '0'),
        isAvailable: washer.is_available ?? true,
        isActive: user?.is_active ?? true,
        assignedAdminId: washer.assigned_admin_id || null,
        assignedAdminName,
        assigned_location: washer.assigned_location || "Not specified",
        totalCheckIns: stats.totalCheckIns,
        completedCheckIns: stats.completedCheckIns,
        averageRating: 4.5, // TODO: Calculate from actual ratings
        createdAt: new Date(user?.created_at || new Date()),
        lastActive: stats.lastActive || new Date(user?.updated_at || new Date()),
        nextOfKin: washer.next_of_kin || [],
        picture_url: washer.picture_url || null
      };
    }) || [];

    return NextResponse.json({
      success: true,
      washers: transformedWashers
    });

  } catch (error) {
    console.error('Fetch washers error:', error);
    return NextResponse.json(
      { success: false, error: 'An unexpected error occurred' },
      { status: 500 }
    );
  }
}


