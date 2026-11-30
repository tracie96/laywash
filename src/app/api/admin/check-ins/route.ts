import { getAdminLocation, getAdminLocationScope, requireActiveUser } from '@/lib/apiAuth';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { selectAll } from '@/lib/supabaseQuery';
import { normalizeWorkerTagNumber } from '@/lib/workerTags';

// Define proper types
interface ServiceData {
  id: string;
  name: string;
  price: number;
  duration: number;
}

interface CheckInServiceItem {
  serviceId: string;
  workerId: string;
  tagId: string;
  materials: Array<{
    materialId: string;
    materialName: string;
    quantity: number;
    unit: string;
  }>;
  serviceData: ServiceData;
}

// Database interface for check_in_materials table
interface CheckInMaterialDB {
  check_in_id: string;
  washer_id: string;
  material_id: string;
  material_name: string;
  quantity_used: number;
  amount: number;
  usage_date: string;
}

interface CheckInService {
  service_name: string;
  price: number;
  duration: number;
}

interface CheckIn {
  id: string;
  customers?: {
    name?: string;
    phone?: string;
    email?: string;
  };
  license_plate: string;
  vehicle_type: string;
  wash_type: string;
  vehicle_color?: string;
  vehicle_model?: string;
  vehicle_make?: string;
  status: string;
  check_in_time: string;
  actual_completion_time?: string;
  assigned_washer?: { name?: string };
  assigned_washer_id?: string;
  passcode?: string;
  washer_completion_status?: boolean;
  worker_tags?: { tag_number: string } | null;
  assigned_admin?: { name?: string };
  total_amount: number;
  remarks?: string;
  valuable_items?: string;
  payment_status: string;
  payment_method?: string;
  customer_id?: string;
  created_at: string;
  updated_at: string;
  user_code?: string;
  reason?: string;
  check_in_services?: CheckInService[];
  [key: string]: unknown; // For other fields we might need
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false
  }
});

// Helper function to calculate estimated duration
function calculateEstimatedDuration(services: CheckInService[]): number {
  if (!services || services.length === 0) return 0;
  return services.reduce((total, service) => total + (service.duration || 0), 0);
}

export async function GET(request: NextRequest) {
  try {
    const auth = await requireActiveUser(request, supabaseAdmin);
    if (auth.error) return auth.error;
    
    const { adminIds: locationAdminIds } = await getAdminLocationScope(supabaseAdmin, auth.user);

    const { searchParams } = new URL(request.url);
    const search = searchParams.get('search') || '';
    const status = searchParams.get('status') || 'all';
    const paymentStatus = searchParams.get('paymentStatus') || 'all';
    const licensePlate = searchParams.get('licensePlate') || '';
    const date = searchParams.get('date') || '';
    const startDate = searchParams.get('startDate') || '';
    const endDate = searchParams.get('endDate') || '';
    const startAt = searchParams.get('startAt');
    const endBefore = searchParams.get('endBefore');
    const utcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
    if ([startAt, endBefore].some(value => value !== null && (!utcTimestamp.test(value) || Number.isNaN(Date.parse(value))))) {
      return NextResponse.json({ success: false, error: 'Invalid check-in date range.' }, { status: 400 });
    }
    const sortBy = searchParams.get('sortBy') || 'check_in_time';
    const sortOrder = searchParams.get('sortOrder') || 'desc';
    let checkIns: CheckIn[] = [];

    const limit = parseInt(searchParams.get('limit') || '', 10);
    // status may be a comma-separated list, e.g. "pending,in_progress"
    const statuses = status === 'all' ? [] : status.split(',').map(s => s.trim()).filter(Boolean);

    // Builds a fresh query each call so pages can be fetched in parallel
    const buildQuery = () => {
      let baseQuery = supabaseAdmin
        .from('car_check_ins')
        .select(`
        id,
        license_plate,
        vehicle_type,
        vehicle_make,
        vehicle_model,
        vehicle_color,
        wash_type,
        status,
        payment_status,
        payment_method,
        check_in_time,
        actual_completion_time,
        total_amount,
        remarks,
        valuable_items,
        passcode,
        user_code,
        reason,
        assigned_washer_id,
        assigned_admin_id,
        customer_id,
        worker_tags (tag_number),
        washer_completion_status,
        created_at,
        updated_at,
        customers (
          id,
          name,
          email,
          phone
        ),
        check_in_services (
          id,
          service_id,
          service_name,
          price,
          duration
        ),
        assigned_washer:users!car_check_ins_assigned_washer_id_fkey (
          id,
          name
        ),
        assigned_admin:users!car_check_ins_assigned_admin_id_fkey (
          id,
          name
        )
      `)
        .order(sortBy, { ascending: sortOrder === 'asc' })
        .order('id');

      // Filter by location (through assigned_admin_id)
      if (locationAdminIds) {
        baseQuery = baseQuery.in('assigned_admin_id', locationAdminIds);
      }

      // Apply license plate filter
      if (licensePlate) {
        baseQuery = baseQuery.ilike('license_plate', licensePlate);
      }

      // Apply date filter - support both single date and date range
      if (startAt || endBefore) {
        if (startAt) baseQuery = baseQuery.gte('check_in_time', startAt);
        if (endBefore) baseQuery = baseQuery.lt('check_in_time', endBefore);
      } else if (date) {
        const targetDate = new Date(date);
        targetDate.setHours(0, 0, 0, 0);
        const endOfDay = new Date(date);
        endOfDay.setHours(23, 59, 59, 999);

        baseQuery = baseQuery
          .gte('check_in_time', targetDate.toISOString())
          .lte('check_in_time', endOfDay.toISOString());
      } else if (startDate || endDate) {
        if (startDate) {
          const start = new Date(startDate + 'T00:00:00');
          baseQuery = baseQuery.gte('check_in_time', start.toISOString());
        }
        if (endDate) {
          const end = new Date(endDate + 'T23:59:59');
          baseQuery = baseQuery.lte('check_in_time', end.toISOString());
        }
      } else {
        // Default to last 30 days if no date filter provided (performance optimization)
        const defaultStartDate = new Date();
        defaultStartDate.setDate(defaultStartDate.getDate() - 30);
        baseQuery = baseQuery.gte('check_in_time', defaultStartDate.toISOString());
      }

      // Apply status filter
      if (statuses.length > 0) {
        baseQuery = baseQuery.in('status', statuses);
      }

      // Apply payment status filter
      if (paymentStatus !== 'all') {
        baseQuery = baseQuery.eq('payment_status', paymentStatus);
      }

      return baseQuery;
    };

    try {
      if (limit > 0 && !search) {
        const { data, error } = await buildQuery().range(0, limit - 1);
        if (error) throw error;
        checkIns = (data || []) as unknown as CheckIn[];
      } else {
        checkIns = await selectAll<CheckIn>(buildQuery);
      }
    } catch (error) {
      console.error('Error fetching check-ins:', error);
      return NextResponse.json(
        { success: false, error: 'Failed to fetch check-ins' },
        { status: 500 }
      );
    }

    // Text search runs in memory; Supabase OR filters across joined tables are unreliable
    if (search) {
      const searchLower = search.toLowerCase();
      const tagQuery = normalizeWorkerTagNumber(search);
      checkIns = checkIns.filter(checkIn => {
        const customerName = checkIn.customers?.name || '';
        const customerPhone = checkIn.customers?.phone || '';
        const plate = checkIn.license_plate || '';
        const userCode = checkIn.user_code || '';
        const passcode = checkIn.passcode || '';

        return customerName.toLowerCase().includes(searchLower) ||
               customerPhone.toLowerCase().includes(searchLower) ||
               plate.toLowerCase().includes(searchLower) ||
               (tagQuery !== '' && checkIn.worker_tags?.tag_number.includes(tagQuery)) ||
               userCode.toLowerCase().includes(searchLower) ||
               passcode.toLowerCase().includes(searchLower);
      });

      if (limit > 0) {
        checkIns = checkIns.slice(0, limit);
      }
    }

    // Transform the data to match the frontend interface
    const transformedCheckIns = checkIns?.map(checkIn => ({
      id: checkIn.id,
      customerName: checkIn.customers?.name || 'Walk-in Customer',
      customerPhone: checkIn.customers?.phone || checkIn.customers?.email || 'N/A',
      licensePlate: checkIn.license_plate,
      tagNumber: checkIn.worker_tags?.tag_number ?? null,
      vehicleType: checkIn.vehicle_type,
      vehicleMake: checkIn.vehicle_make || 'N/A',
      washType: checkIn.wash_type,
      vehicleColor: checkIn.vehicle_color || 'N/A',
      vehicleModel: checkIn.vehicle_model || 'N/A',
      services: checkIn.check_in_services?.map((cis: CheckInService) => 
        cis.service_name || 'Unknown Service'
      ).filter(Boolean) || [],
      status: checkIn.status,
      checkInTime: new Date(checkIn.check_in_time),
      completedTime: checkIn.actual_completion_time ? new Date(checkIn.actual_completion_time) : undefined,
      paidTime: checkIn.payment_status === 'paid' ? checkIn.actual_completion_time ? new Date(checkIn.actual_completion_time) : undefined : undefined,
      assignedWasher: checkIn.assigned_washer?.name || 'Unassigned',
      assignedWasherId: checkIn.assigned_washer_id,
      passcode: checkIn.passcode,
      washerCompletionStatus: checkIn.washer_completion_status || false,
      assignedAdmin: checkIn.assigned_admin?.name || 'Unassigned',
      estimatedDuration: calculateEstimatedDuration(checkIn.check_in_services || []),
      actualDuration: checkIn.actual_completion_time && checkIn.check_in_time 
        ? Math.round((new Date(checkIn.actual_completion_time).getTime() - new Date(checkIn.check_in_time).getTime()) / (1000 * 60))
        : undefined,
      totalPrice: checkIn.total_amount,
      specialInstructions: checkIn.remarks || checkIn.valuable_items || undefined,
      paymentStatus: checkIn.payment_status,
      paymentMethod: checkIn.payment_method,
      customerId: checkIn.customer_id,
      createdAt: checkIn.created_at,
      updatedAt: checkIn.updated_at,
      userCode: checkIn.user_code,
      reason: checkIn.reason
    })) || [];

    return NextResponse.json({
      success: true,
      checkIns: transformedCheckIns
    });

  } catch (error) {
    console.error('Fetch check-ins error:', error);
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
    const currentAdminId = auth.user.id;
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    const body = await request.json();
    const {
      customerId,
      licensePlate,
      vehicleType,
      vehicleMake,
      washType,
      vehicleColor,
      vehicleModel,
      services,
      remarks,
      valuableItems,
      securityCode,
      userCode,
      reason
    } = body;

    // Validate required fields
    if (!licensePlate || !vehicleType || !washType || !Array.isArray(services) || services.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Missing required fields' },
        { status: 400 }
      );
    }


    const serviceItems = services as CheckInServiceItem[];
    const tagIds = new Set<string>();
    for (const service of serviceItems) {
      if (!uuidRegex.test(service?.serviceData?.id) || !service.serviceData.name) {
        return NextResponse.json({ success: false, error: 'Choose a valid service.' }, { status: 400 });
      }
      if (typeof service.tagId !== 'string' || !uuidRegex.test(service.tagId)) {
        return NextResponse.json({
          success: false, error: `Choose a tag for ${service.serviceData.name}.`, serviceId: service.serviceId
        }, { status: 400 });
      }

      const tagId = service.tagId.toLowerCase();
      if (tagIds.has(tagId)) {
        return NextResponse.json({
          success: false, error: 'Choose a different tag for each service.', serviceId: service.serviceId
        }, { status: 400 });
      }
      tagIds.add(tagId);
    }

    if (!(await getAdminLocation(supabaseAdmin, currentAdminId))) {
      return NextResponse.json({
        success: false, error: 'Your admin account needs an assigned location before you can use tags.'
      }, { status: 403 });
    }

    // Validate that all services have workers assigned
    const servicesWithoutWorkers = services.filter((service: CheckInServiceItem) => !service.workerId);
    if (servicesWithoutWorkers.length > 0) {
      return NextResponse.json(
        { success: false, error: 'All services must have a worker assigned' },
        { status: 400 }
      );
    }
    
    // Get all unique worker IDs
    const workerIds = [...new Set(services.map((service: CheckInServiceItem) => service.workerId))];
    
    // Validate all worker ID formats
    for (const workerId of workerIds) {
      if (!uuidRegex.test(workerId as string)) {
        return NextResponse.json(
          { success: false, error: `Invalid worker ID format: ${workerId}` },
          { status: 400 }
        );
      }
    }
    
    // Validate that all workers exist
    const { data: workers, error: workersError } = await supabaseAdmin
      .from('users')
      .select('id, role')
      .in('id', workerIds)
      .eq('role', 'car_washer');
      
    if (workersError || !workers || workers.length !== workerIds.length) {
      return NextResponse.json(
        { success: false, error: 'One or more workers not found or invalid role' },
        { status: 400 }
      );
    }
    
    const entries = serviceItems.map(service => ({
      check_in: {
        customer_id: customerId || null,
        license_plate: licensePlate,
        vehicle_type: vehicleType,
        wash_type: washType,
        vehicle_color: vehicleColor,
        vehicle_model: vehicleModel,
        vehicle_make: vehicleMake,
        remarks,
        valuable_items: valuableItems,
        assigned_washer_id: service.workerId,
        tag_id: service.tagId.toLowerCase(),
        assigned_admin_id: currentAdminId,
        estimated_completion_time: new Date(Date.now() + ((service.serviceData.duration || 30) * 60 * 1000)).toISOString(),
        total_amount: service.serviceData.price || 0,
        user_code: userCode || null,
        passcode: securityCode,
        reason,
      },
      service: {
        service_id: service.serviceData.id,
        service_name: service.serviceData.name,
        price: service.serviceData.price,
        duration: service.serviceData.duration,
      },
    }));

    const { data: checkIns, error: checkInError } = await supabaseAdmin
      .rpc('save_tagged_check_ins_with_services', { entries });

    if (checkInError) {
      if (checkInError.code === 'PT422') {
        const service = serviceItems.find(item => item.serviceData.id.toLowerCase() === checkInError.details);
        const error = service
          ? `${service.serviceData.name} is no longer available. Choose another service.`
          : checkInError.message;
        return NextResponse.json({ success: false, error }, { status: 422 });
      }

      if (checkInError.code === 'PT409' || (checkInError.code === '23505' && checkInError.message.includes('car_check_ins_held_worker_tag_idx'))) {
        const service = serviceItems.find(item => checkInError.details?.includes(item.tagId.toLowerCase()));
        return NextResponse.json({
          success: false,
          error: service
            ? `The tag for ${service.serviceData.name} is no longer available. Choose another tag.`
            : 'A selected tag is no longer available. Refresh the tags and try again.',
          serviceId: service?.serviceId,
        }, { status: 409 });
      }

      console.error('Error creating check-ins:', checkInError);
      return NextResponse.json({ success: false, error: 'Failed to create check-ins.' }, { status: 500 });
    }

    const savedRows: (CheckIn & { tag_id: string; tag_number: string })[] = checkIns;
    const checkInsByTag = new Map(savedRows.map(checkIn => [checkIn.tag_id, checkIn]));
    const createdCheckIns = serviceItems.map(service => ({
      checkIn: checkInsByTag.get(service.tagId.toLowerCase())!,
      service,
    }));

    // Check if customer has a bonus
    let customerHasBonus = false;
    if (customerId) {
      const { data: bonuses, error: bonusError } = await supabaseAdmin
        .from('bonuses')
        .select('id, status')
        .eq('recipient_id', customerId)
        .eq('type', 'customer')
        .in('status', ['pending', 'approved']);
      
      if (!bonusError && bonuses && bonuses.length > 0) {
        customerHasBonus = true;
        console.log(`Customer ${customerId} has ${bonuses.length} active bonus(es)`);
      }
    }

    // Calculate income and store materials for each saved check-in
    for (const { checkIn, service } of createdCheckIns) {
      // Fetch service details including commission percentages from services table
      const { data: serviceDetails, error: serviceDetailsError } = await supabaseAdmin
        .from('services')
        .select('id, company_commission_percentage, washer_commission_percentage')
        .eq('id', service.serviceData.id)
        .single();

      if (serviceDetailsError) {
        console.error('Error fetching service details for:', service.serviceData.name, serviceDetailsError);
        // Continue without income calculation
      }

      let companyIncome = 0;
      let washerIncome = 0;
      
      // If customer has bonus, company income should be 0
      if (customerHasBonus) {
        companyIncome = 0;
        console.log(`Setting company income to 0 for check-in ${checkIn.id} due to customer bonus`);
      } else if (serviceDetails?.company_commission_percentage && service.serviceData.price) {
        companyIncome = (service.serviceData.price * serviceDetails.company_commission_percentage) / 100;
      }
      
      // Washer income is always calculated normally
      if (serviceDetails?.washer_commission_percentage && service.serviceData.price) {
        washerIncome = (service.serviceData.price * serviceDetails.washer_commission_percentage) / 100;
      }
      
      // Update the check-in with the calculated incomes
      const updateData: { company_income?: number; washer_income?: number } = {};
      // Always set company_income, even if it's 0 (for customers with bonus)
      if (companyIncome >= 0) {
        updateData.company_income = companyIncome;
      }
      if (washerIncome > 0) {
        updateData.washer_income = washerIncome;
      }
      
      if (Object.keys(updateData).length > 0) {
        const { error: updateError } = await supabaseAdmin
          .from('car_check_ins')
          .update(updateData)
          .eq('id', checkIn.id);

        if (updateError) {
          console.error('Error updating incomes:', updateError);
          // Note: We don't fail here as the check-in was created successfully
        } else {
          console.log(`Updated incomes for check-in ${checkIn.id}: company=${companyIncome}, washer=${washerIncome}`);
        }
      }

      // Store materials for this specific service in check_in_materials table
      const checkInMaterials: CheckInMaterialDB[] = [];
      
      if (service.materials && service.materials.length > 0) {
        for (const material of service.materials) {
          checkInMaterials.push({
            check_in_id: checkIn.id,
            washer_id: service.workerId,
            material_id: material.materialId,
            material_name: material.materialName,
            quantity_used: material.quantity,
            amount: 0, // Default amount, can be updated later if needed
            usage_date: new Date().toISOString()
          });
        }
      }
console.log('Check-in materials:', checkInMaterials);
      if (checkInMaterials.length > 0) {
        console.log('Inserting check-in materials:', checkInMaterials);
        
        // Insert materials, handling potential conflicts gracefully
        const { error: materialsError } = await supabaseAdmin
          .from('check_in_materials')
          .insert(checkInMaterials);

        if (materialsError) {
          // If it's a unique constraint violation, log it but don't fail
          if (materialsError.code === '23505') {
            console.log('Some materials already exist for this check-in, skipping duplicates');
          } else {
            console.error('Error creating check-in materials:', materialsError);
          }
          // Note: We don't fail here as the check-in was created successfully
        } else {
          console.log('Successfully stored materials for check-in:', checkIn.id);
        }
      }
    }

    return NextResponse.json({
      success: true,
      message: `Successfully created ${createdCheckIns.length} check-in(s)`,
      checkIns: createdCheckIns.map(({ checkIn, service }) => ({
        id: checkIn.id,
        serviceName: service.serviceData.name,
        tagNumber: checkIn.tag_number,
        workerId: service.workerId,
        customerId: checkIn.customer_id,
        licensePlate: checkIn.license_plate,
        vehicleType: checkIn.vehicle_type,
        vehicleMake: checkIn.vehicle_make,
        washType: checkIn.wash_type,
        vehicleColor: checkIn.vehicle_color,
        vehicleModel: checkIn.vehicle_model,
        remarks: checkIn.remarks,
        valuableItems: checkIn.valuable_items,
        assignedWasherId: checkIn.assigned_washer_id,
        assignedAdminId: checkIn.assigned_admin_id,
        estimatedDuration: service.serviceData.duration,
        totalAmount: checkIn.total_amount,
        userCode: checkIn.user_code,
        reason: checkIn.reason,
        status: checkIn.status,
        paymentStatus: checkIn.payment_status,
        checkInTime: checkIn.check_in_time,
        createdAt: checkIn.created_at
      }))
    });

  } catch (error) {
    console.error('Create check-in error:', error);
    return NextResponse.json(
      { success: false, error: 'An unexpected error occurred' },
      { status: 500 }
    );
  }
}
