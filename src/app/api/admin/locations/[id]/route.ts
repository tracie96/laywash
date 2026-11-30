import { NextRequest, NextResponse } from 'next/server';
import { LocationService, locationErrorResponse } from '../../../../../lib/locationService';
import { UpdateLocationData } from '../../../../../types/location';

// GET /api/admin/locations/[id] - Get a specific location
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const location = await new LocationService(request.headers.get('Authorization')).getLocationById(id);
    
    if (!location) {
      return NextResponse.json(
        { success: false, error: 'Location not found' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: location
    });
  } catch (error) {
    return locationErrorResponse(error, 'Failed to fetch location');
  }
}

// PUT /api/admin/locations/[id] - Update a location
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const body: UpdateLocationData = await request.json();
    
    // Validate that at least one field is provided
    if (!body.address && !body.lga && body.is_active === undefined) {
      return NextResponse.json(
        { success: false, error: 'At least one field must be provided for update' },
        { status: 400 }
      );
    }

    const { id } = await params;
    const updatedLocation = await new LocationService(request.headers.get('Authorization')).updateLocation(id, body);
    
    if (!updatedLocation) {
      return NextResponse.json(
        { success: false, error: 'Location not found or you do not have permission to edit it.' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: updatedLocation
    });
  } catch (error) {
    return locationErrorResponse(error, 'Failed to update location');
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const success = await new LocationService(request.headers.get('Authorization')).deleteLocation(id);
    
    if (!success) {
      return NextResponse.json(
        { success: false, error: 'Location not found or you do not have permission to deactivate it.' },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Location deactivated successfully'
    });
  } catch (error) {
    return locationErrorResponse(error, 'Failed to delete location');
  }
}

