import { requireActiveUser } from '@/lib/apiAuth';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { SMSService } from '../../../../lib/sms';
import { selectAll, selectByIds } from '@/lib/supabaseQuery';
import { recordInventoryMovement } from '@/lib/inventoryMovements';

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
    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type') || 'all';
    const status = searchParams.get('status') || 'all';
    const sortBy = searchParams.get('sortBy') || 'created_at';
    const sortOrder = searchParams.get('sortOrder') || 'desc';

    // Build the query - fetch bonuses without joins
    const buildQuery = () => {
      let query = supabaseAdmin
        .from('bonuses')
        .select('*')
        .order(sortBy, { ascending: sortOrder === 'asc' })
        .order('id');

      // Apply type filter
      if (type !== 'all') {
        query = query.eq('type', type);
      }

      // Apply status filter
      if (status !== 'all') {
        query = query.eq('status', status);
      }

      return query;
    };

    // Page through all rows; a single request is capped at 1000
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let bonuses: any[] | null = null;
    let error: { message?: string } | null = null;
    try {
      bonuses = await selectAll(buildQuery);
    } catch (err) {
      error = err as { message?: string };
    }

    if (error) {
      console.error('Error fetching bonuses:', error);
      
      // Check if the error is due to missing table
      if (error.message && error.message.includes('relation "bonuses" does not exist')) {
        return NextResponse.json(
          { 
            success: false, 
            error: 'Bonuses table does not exist. Please create the bonuses table in your database first.',
            needsTableCreation: true
          },
          { status: 500 }
        );
      }
      
      return NextResponse.json(
        { success: false, error: 'Failed to fetch bonuses' },
        { status: 500 }
      );
    }

    // Fetch recipient data in batches instead of one query per bonus
    type Recipient = { id: string; name: string; email?: string; phone?: string };
    const customerIds = (bonuses || []).filter(b => b.type === 'customer').map(b => b.recipient_id);
    const washerIds = (bonuses || []).filter(b => b.type !== 'customer').map(b => b.recipient_id);

    const recipients = new Map<string, Recipient>();
    try {
      const [customers, washers] = await Promise.all([
        selectByIds<Recipient>(customerIds, ids => supabaseAdmin
          .from('customers')
          .select('id, name, email, phone')
          .in('id', ids)),
        selectByIds<Recipient>(washerIds, ids => supabaseAdmin
          .from('users')
          .select('id, name, email, phone')
          .in('id', ids)
          .eq('role', 'car_washer'))
      ]);
      for (const r of [...customers, ...washers]) recipients.set(r.id, r);
    } catch (err) {
      console.error('Error fetching recipient data:', err);
    }

    const transformedBonuses = (bonuses || []).map(bonus => {
      const recipient = recipients.get(bonus.recipient_id);

      return {
        id: bonus.id,
        type: bonus.type,
        recipientId: bonus.recipient_id,
        recipientName: recipient?.name || 'Unknown',
        recipientEmail: recipient?.email || '',
        recipientPhone: recipient?.phone || '',
        amount: bonus.amount,
        reason: bonus.reason,
        milestone: bonus.milestone,
        status: bonus.status,
        approvedBy: bonus.approved_by,
        approvedAt: bonus.approved_at,
        paidAt: bonus.paid_at,
        createdAt: bonus.created_at,
        bonusType: bonus.bonus_type,
        serviceId: bonus.service_id,
        itemId: bonus.item_id
      };
    });

    return NextResponse.json({
      success: true,
      bonuses: transformedBonuses
    });

  } catch (error) {
    console.error('Fetch bonuses error:', error);
    return NextResponse.json(
      { success: false, error: 'An unexpected error occurred' },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await requireActiveUser(request, supabaseAdmin);
    if (auth.error) return auth.error;

    const { 
      type, 
      recipientId, 
      amount, 
      reason, 
      milestone,
      bonusType, // 'cash', 'service', 'item'
      serviceId,
      itemId
    } = await request.json();

    // Validate required input
    if (!type || !recipientId || !amount || !reason) {
      return NextResponse.json(
        { success: false, error: 'Missing required fields: type, recipientId, amount, and reason are required' },
        { status: 400 }
      );
    }

    // Handle Inventory Item Logic
    if (bonusType === 'item' && itemId) {
      // Check and deduct stock
      const { data: item, error: itemError } = await supabaseAdmin
        .from('inventory')
        .select('name, current_stock')
        .eq('id', itemId)
        .single();

      if (itemError || !item) {
        return NextResponse.json(
          { success: false, error: 'Selected item not found' },
          { status: 400 }
        );
      }

      if (item.current_stock <= 0) {
        return NextResponse.json(
          { success: false, error: `Item "${item.name}" is out of stock` },
          { status: 400 }
        );
      }

      // Deduct stock
      const { error: updateError } = await supabaseAdmin
        .from('inventory')
        .update({ current_stock: item.current_stock - 1 })
        .eq('id', itemId);

      if (updateError) {
        console.error('Failed to deduct stock:', updateError);
        return NextResponse.json(
          { success: false, error: 'Failed to update inventory stock' },
          { status: 500 }
        );
      }

      await recordInventoryMovement(supabaseAdmin, {
        inventoryItemId: itemId,
        movementType: 'bonus',
        previousBalance: item.current_stock,
        newBalance: item.current_stock - 1,
        adminId: auth.user.id,
        reason: `Bonus item: ${reason}`
      });
    }

    // Validate type
    if (!['customer', 'washer'].includes(type)) {
      return NextResponse.json(
        { success: false, error: 'Invalid bonus type. Must be either "customer" or "washer"' },
        { status: 400 }
      );
    }

    // Validate amount
    if (amount <= 0) {
      return NextResponse.json(
        { success: false, error: 'Bonus amount must be greater than 0' },
        { status: 400 }
      );
    }

    // Check if recipient exists and get their information
    let recipientExists = false;
    let recipientName = '';
    let recipientPhone = '';
    
    if (type === 'customer') {
      const { data: customer } = await supabaseAdmin
        .from('customers')
        .select('id, name, phone')
        .eq('id', recipientId)
        .single();
      recipientExists = !!customer;
      if (customer) {
        recipientName = customer.name;
        recipientPhone = customer.phone;
      }
    } else {
      const { data: washer } = await supabaseAdmin
        .from('users')
        .select('id, name, phone')
        .eq('id', recipientId)
        .eq('role', 'car_washer')
        .single();
      recipientExists = !!washer;
      if (washer) {
        recipientName = washer.name;
        recipientPhone = washer.phone;
      }
    }

    if (!recipientExists) {
      return NextResponse.json(
        { success: false, error: `Recipient not found` },
        { status: 400 }
      );
    }

    // Create bonus in the database
    const { data: bonus, error: insertError } = await supabaseAdmin
      .from('bonuses')
      .insert({
        type,
        recipient_id: recipientId,
        amount,
        reason,
        milestone: milestone || null,
        bonus_type: bonusType || 'cash',
        service_id: serviceId || null,
        item_id: itemId || null,
        status: 'pending',
        created_at: new Date().toISOString()
      })
      .select()
      .single();

    if (insertError) {
      console.error('Create bonus error:', insertError);
      
      // Check if the error is due to missing table
      if (insertError.message && insertError.message.includes('relation "bonuses" does not exist')) {
        return NextResponse.json(
          { 
            success: false, 
            error: 'Bonuses table does not exist. Please create the bonuses table in your database first.',
            needsTableCreation: true
          },
          { status: 500 }
        );
      }
      
      return NextResponse.json(
        { success: false, error: 'Failed to create bonus' },
        { status: 500 }
      );
    }

    // Send SMS notification for customer bonuses
    if (type === 'customer' && recipientPhone) {
      try {
        const smsMessage = `Congratulations ${recipientName}! You've been awarded a bonus of ₦${amount} for: ${reason}${milestone ? ` (${milestone})` : ''}. Thank you for being a valued customer at LayWasho!`;
        await SMSService.sendCustomMessage(recipientPhone, smsMessage);
        console.log('SMS sent successfully to customer for bonus award');
      } catch (smsError) {
        console.error('Failed to send SMS for bonus award:', smsError);
        // Don't fail the bonus creation if SMS fails
      }
    }

    return NextResponse.json({
      success: true,
      bonus: {
        id: bonus.id,
        type: bonus.type,
        recipientId: bonus.recipient_id,
        amount: bonus.amount,
        reason: bonus.reason,
        milestone: bonus.milestone,
        status: bonus.status,
        createdAt: bonus.created_at
      }
    });

  } catch (error) {
    console.error('Create bonus error:', error);
    return NextResponse.json(
      { success: false, error: 'An unexpected error occurred' },
      { status: 500 }
    );
  }
}
