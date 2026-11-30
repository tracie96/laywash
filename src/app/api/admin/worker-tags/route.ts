import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { getAdminLocation, requireActiveUser } from '@/lib/apiAuth';
import { selectAll } from '@/lib/supabaseQuery';
import { normalizeWorkerTagNumber, workerTagNumberPattern, type WorkerTag } from '@/lib/workerTags';

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

type WorkerTagRow = { id: string; tag_number: string; created_at: string };

const tagFields = 'id, tag_number, created_at';
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function fail(error: string, status: number) {
  return NextResponse.json({ success: false, error }, { status });
}

async function requireTagLocation(request: Request) {
  const auth = await requireActiveUser(request, supabaseAdmin, ['admin']);
  if (auth.error) return { error: auth.error };

  const location = await getAdminLocation(supabaseAdmin, auth.user.id);
  if (!location) return { error: fail('Your admin account needs an assigned location before you can use tags.', 403) };
  return { location };
}

function toTag(row: WorkerTagRow, available: boolean): WorkerTag {
  return { id: row.id, tagNumber: row.tag_number, createdAt: row.created_at, available };
}

export async function GET(request: Request) {
  try {
    const scope = await requireTagLocation(request);
    if (scope.error) return scope.error;

    const availableOnly = new URL(request.url).searchParams.get('available') === 'true';
    const location = scope.location;
    const availableTags = selectAll<WorkerTagRow>(() =>
      supabaseAdmin.rpc('available_worker_tags', { admin_location_id: location })
        .order('tag_number')
    );

    if (availableOnly) {
      return NextResponse.json({ success: true, tags: (await availableTags).map(row => toTag(row, true)) });
    }

    const [activeRows, availableRows] = await Promise.all([
      selectAll<WorkerTagRow>(() => supabaseAdmin.from('worker_tags').select(tagFields)
        .eq('location_id', location).is('archived_at', null)
        .order('created_at', { ascending: false }).order('id')),
      availableTags,
    ]);

    const availableIds = new Set(availableRows.map(row => row.id));
    return NextResponse.json({ success: true, tags: activeRows.map(row => toTag(row, availableIds.has(row.id))) });
  } catch (error) {
    console.error('Load worker tags failed:', error);
    return fail('Could not load tags. Please try again.', 500);
  }
}

export async function POST(request: Request) {
  try {
    const scope = await requireTagLocation(request);
    if (scope.error) return scope.error;

    const body = await request.json().catch(() => null);
    const tagNumber = typeof body?.tagNumber === 'string' ? normalizeWorkerTagNumber(body.tagNumber) : '';
    if (!workerTagNumberPattern.test(tagNumber)) return fail('Enter exactly six digits.', 400);

    const { data, error } = await supabaseAdmin.from('worker_tags')
      .insert({ tag_number: tagNumber, location_id: scope.location })
      .select(tagFields).single();

    if (error?.code === '23505') return fail('That tag number already exists.', 409);
    if (error) throw error;
    return NextResponse.json({ success: true, tag: toTag(data, true) }, { status: 201 });
  } catch (error) {
    console.error('Create worker tag failed:', error);
    return fail('Could not create the tag. Please try again.', 500);
  }
}

export async function PATCH(request: Request) {
  try {
    const scope = await requireTagLocation(request);
    if (scope.error) return scope.error;

    const body = await request.json().catch(() => null);
    if (typeof body?.tagId !== 'string' || !uuidPattern.test(body.tagId)) {
      return fail('Choose a tag to archive.', 400);
    }

    const { data, error } = await supabaseAdmin.from('worker_tags')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', body.tagId).eq('location_id', scope.location).is('archived_at', null)
      .select('id').maybeSingle();

    if (error?.code === 'PT409') return fail(error.message, 409);
    if (error) throw error;
    if (!data) return fail('Tag not found at your location.', 404);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Archive worker tag failed:', error);
    return fail('Could not archive the tag. Please try again.', 500);
  }
}
