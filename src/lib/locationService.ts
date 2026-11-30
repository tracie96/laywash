import { createClient } from '@supabase/supabase-js';
import { Location, CreateLocationData, UpdateLocationData, LocationFilters, LocationStats } from '../types/location';

export class LocationService {
  private readonly supabase;

  constructor(authorization: string | null) {
    if (!authorization?.startsWith('Bearer ')) {
      throw new LocationAccessError('Sign in to access locations.', 401);
    }

    this.supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        auth: { autoRefreshToken: false, persistSession: false },
        global: { headers: { Authorization: authorization } },
      }
    );
  }

  /**
   * Create a new location
   */
  async createLocation(data: CreateLocationData): Promise<Location | null> {
    const { data: location, error } = await this.supabase
      .from('locations')
      .insert([data])
      .select()
      .single();

    if (error) throw error;

    return location;
  }

  /**
   * Get all locations with optional filters
   */
  async getLocations(filters?: LocationFilters): Promise<Location[]> {
    let query = this.supabase
      .from('locations')
      .select('*')
      .order('created_at', { ascending: false });

    if (filters?.lga) {
      query = query.eq('lga', filters.lga);
    }

    if (filters?.is_active !== undefined) {
      query = query.eq('is_active', filters.is_active);
    }

    if (filters?.search) {
      query = query.or(`address.ilike.%${filters.search}%,lga.ilike.%${filters.search}%`);
    }

    const { data: locations, error } = await query;

    if (error) throw error;

    return locations || [];
  }

  /**
   * Get a single location by ID
   */
  async getLocationById(id: string): Promise<Location | null> {
    const { data: location, error } = await this.supabase
      .from('locations')
      .select('*')
      .eq('id', id)
      .maybeSingle();

    if (error) throw error;

    return location;
  }

  /**
   * Update a location
   */
  async updateLocation(id: string, data: UpdateLocationData): Promise<Location | null> {
    const { data: location, error } = await this.supabase
      .from('locations')
      .update(data)
      .eq('id', id)
      .select()
      .maybeSingle();

    if (error) throw error;

    return location;
  }

  /**
   * Delete a location (soft delete by setting is_active to false)
   */
  async deleteLocation(id: string): Promise<boolean> {
    const { data, error } = await this.supabase
      .from('locations')
      .update({ is_active: false })
      .eq('id', id)
      .select('id')
      .maybeSingle();

    if (error) throw error;

    return Boolean(data);
  }

  /**
   * Get location statistics
   */
  async getLocationStats(): Promise<LocationStats | null> {
    const { data: locations, error } = await this.supabase
      .from('locations')
      .select('lga, is_active');

    if (error) throw error;

    const totalLocations = locations?.length || 0;
    const activeLocations = locations?.filter(loc => loc.is_active).length || 0;
    const inactiveLocations = totalLocations - activeLocations;

    // Group by LGA
    const lgaCounts = locations?.reduce((acc, loc) => {
      const lga = loc.lga;
      acc[lga] = (acc[lga] || 0) + 1;
      return acc;
    }, {} as Record<string, number>) || {};

    const locationsByLga = Object.entries(lgaCounts).map(([lga, count]) => ({
      lga,
      count
    }));

    return {
      total_locations: totalLocations,
      active_locations: activeLocations,
      inactive_locations: inactiveLocations,
      locations_by_lga: locationsByLga
    };
  }

  /**
   * Get all unique LGAs
   */
  async getUniqueLGAs(): Promise<string[]> {
    const { data: locations, error } = await this.supabase
      .from('locations')
      .select('lga')
      .eq('is_active', true);

    if (error) throw error;

    const uniqueLGAs = [...new Set(locations?.map(loc => loc.lga) || [])];
    return uniqueLGAs.sort();
  }
}


class LocationAccessError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function locationErrorResponse(error: unknown, fallback: string) {
  if (error instanceof LocationAccessError) {
    return Response.json({ success: false, error: error.message }, { status: error.status });
  }

  if (error && typeof error === 'object' && 'code' in error) {
    if (error.code === '42501') {
      return Response.json(
        { success: false, error: 'You do not have permission to manage locations.' },
        { status: 403 }
      );
    }

    if (error.code === 'PGRST301' || error.code === 'PGRST303') {
      return Response.json(
        { success: false, error: 'Your session has expired. Sign in and try again.' },
        { status: 401 }
      );
    }
  }

  console.error(fallback, error);
  return Response.json({ success: false, error: fallback }, { status: 500 });
}
