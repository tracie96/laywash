import type { SupabaseClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import type { UserRole } from '@/types/carwash';

const adminRoles: readonly UserRole[] = ['admin', 'super_admin'];

export async function requireActiveUser(
  request: Request,
  supabase: SupabaseClient,
  allowedRoles: readonly UserRole[] = adminRoles
) {
  const token = request.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) {
    return { error: NextResponse.json({ success: false, error: 'Sign in to continue.' }, { status: 401 }) };
  }

  const { data: { user }, error: authError } = await supabase.auth.getUser(token);
  if (authError && authError.status && authError.status >= 500) {
    return { error: NextResponse.json({ success: false, error: 'Unable to verify your session.' }, { status: 503 }) };
  }
  if (authError || !user) {
    return { error: NextResponse.json({ success: false, error: 'Sign in again to continue.' }, { status: 401 }) };
  }

  const { data: profile, error: profileError } = await supabase
    .from('users')
    .select('role, is_active')
    .eq('id', user.id)
    .maybeSingle();

  if (profileError) {
    console.error('Failed to load API caller profile:', profileError);
    return { error: NextResponse.json({ success: false, error: 'Unable to verify your permissions.' }, { status: 500 }) };
  }
  if (!profile?.is_active || !allowedRoles.includes(profile.role)) {
    return { error: NextResponse.json({ success: false, error: 'You do not have access to this operation.' }, { status: 403 }) };
  }

  return { user: { id: user.id, role: profile.role as UserRole } };
}

export async function getAdminLocationScope(
  supabase: SupabaseClient,
  user: { id: string; role: UserRole }
): Promise<{ location: string | null; adminIds: string[] | null }> {
  if (user.role === 'super_admin') {
    return { location: null, adminIds: null };
  }

  const location = await getAdminLocation(supabase, user.id);
  if (!location) {
    return { location: null, adminIds: [user.id] };
  }

  const { data: locationAdmins, error: locationError } = await supabase
    .from('admin_profiles')
    .select('user_id')
    .eq('location', location);

  if (locationError) throw locationError;

  return {
    location,
    adminIds: [...new Set([user.id, ...locationAdmins.map(admin => admin.user_id)])],
  };
}

export async function getAdminLocation(supabase: SupabaseClient, userId: string): Promise<string | null> {
  const { data, error } = await supabase
    .from('admin_profiles')
    .select('location')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) throw error;
  return data?.location ?? null;
}
