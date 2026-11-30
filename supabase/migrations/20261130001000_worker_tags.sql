CREATE TABLE public.worker_tags (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tag_number text NOT NULL UNIQUE CHECK (tag_number ~ '^[0-9]{7}$'),
    location_id uuid NOT NULL REFERENCES public.locations (id),
    created_at timestamptz NOT NULL DEFAULT now(),
    archived_at timestamptz
);

ALTER TABLE public.worker_tags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.worker_tags FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.worker_tags TO service_role;

CREATE INDEX worker_tags_active_location_idx ON public.worker_tags (location_id, tag_number)
WHERE archived_at IS NULL;

ALTER TABLE public.car_check_ins
    ADD COLUMN tag_id uuid REFERENCES public.worker_tags (id);

CREATE FUNCTION public.check_in_holds_worker_tag(
    check_in_status public.check_in_status,
    payment_status public.payment_status_type
) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = ''
AS $$
    SELECT check_in_status IS DISTINCT FROM 'cancelled'
        AND (check_in_status IS DISTINCT FROM 'completed' OR payment_status IS DISTINCT FROM 'paid');
$$;

CREATE UNIQUE INDEX car_check_ins_held_worker_tag_idx ON public.car_check_ins (tag_id)
WHERE tag_id IS NOT NULL AND public.check_in_holds_worker_tag(status, payment_status);

CREATE FUNCTION public.available_worker_tags(admin_location_id uuid)
RETURNS SETOF public.worker_tags
LANGUAGE sql STABLE SET search_path = ''
AS $$
    SELECT tag.*
    FROM public.worker_tags tag
    WHERE tag.location_id = admin_location_id
        AND tag.archived_at IS NULL
        AND NOT EXISTS (
            SELECT 1 FROM public.car_check_ins check_in
            WHERE check_in.tag_id = tag.id
                AND public.check_in_holds_worker_tag(check_in.status, check_in.payment_status)
        )
    ORDER BY tag.tag_number;
$$;

REVOKE ALL ON FUNCTION public.available_worker_tags(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.available_worker_tags(uuid) TO service_role;

CREATE FUNCTION public.validate_check_in_worker_tag()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
    selected_tag public.worker_tags%ROWTYPE;
    new_assignment boolean := true;
BEGIN
    IF NEW.tag_id IS NULL THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        new_assignment := NEW.tag_id IS DISTINCT FROM OLD.tag_id;
        IF NOT new_assignment AND (
            NOT public.check_in_holds_worker_tag(NEW.status, NEW.payment_status)
            OR public.check_in_holds_worker_tag(OLD.status, OLD.payment_status)
        ) THEN
            RETURN NEW;
        END IF;
    END IF;

    -- Serialize tag claims and reopening with archiving.
    SELECT * INTO selected_tag
    FROM public.worker_tags
    WHERE id = NEW.tag_id
    FOR UPDATE;

    IF NOT FOUND OR selected_tag.archived_at IS NOT NULL
        OR EXISTS (
            SELECT 1 FROM public.car_check_ins check_in
            WHERE check_in.tag_id = NEW.tag_id AND check_in.id <> NEW.id
                AND public.check_in_holds_worker_tag(check_in.status, check_in.payment_status)
        )
        OR (new_assignment AND NOT EXISTS (
            SELECT 1 FROM public.admin_profiles profile
            WHERE profile.user_id = NEW.assigned_admin_id AND profile.location = selected_tag.location_id
        ))
    THEN
        RAISE SQLSTATE 'PT409' USING MESSAGE = 'This worker tag is no longer available.', DETAIL = NEW.tag_id::text;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER validate_check_in_worker_tag
BEFORE INSERT OR UPDATE OF tag_id, status, payment_status ON public.car_check_ins
FOR EACH ROW EXECUTE FUNCTION public.validate_check_in_worker_tag();

CREATE FUNCTION public.validate_worker_tag_archive()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
    IF NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL AND EXISTS (
        SELECT 1 FROM public.car_check_ins check_in
        WHERE check_in.tag_id = OLD.id
            AND public.check_in_holds_worker_tag(check_in.status, check_in.payment_status)
    ) THEN
        RAISE SQLSTATE 'PT409' USING MESSAGE = 'This tag is in use and cannot be archived.';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER validate_worker_tag_archive
BEFORE UPDATE OF archived_at ON public.worker_tags
FOR EACH ROW EXECUTE FUNCTION public.validate_worker_tag_archive();

REVOKE ALL ON FUNCTION public.validate_check_in_worker_tag() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.validate_worker_tag_archive() FROM PUBLIC, anon, authenticated;
