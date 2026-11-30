import { NextResponse } from 'next/server';
import { LocationService, locationErrorResponse } from '../../../../../lib/locationService';

// GET /api/admin/locations/lgas - Get all unique LGAs
export async function GET(request: Request) {
  try {
    const lgas = await new LocationService(request.headers.get('Authorization')).getUniqueLGAs();
    
    return NextResponse.json({
      success: true,
      data: lgas
    });
  } catch (error) {
    return locationErrorResponse(error, 'Failed to fetch LGAs');
  }
}

