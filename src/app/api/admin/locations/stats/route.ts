import { NextResponse } from 'next/server';
import { LocationService, locationErrorResponse } from '../../../../../lib/locationService';

// GET /api/admin/locations/stats - Get location statistics
export async function GET(request: Request) {
  try {
    const stats = await new LocationService(request.headers.get('Authorization')).getLocationStats();
    
    if (!stats) {
      return NextResponse.json(
        { success: false, error: 'Failed to fetch location statistics' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      data: stats
    });
  } catch (error) {
    return locationErrorResponse(error, 'Failed to fetch location statistics');
  }
}

