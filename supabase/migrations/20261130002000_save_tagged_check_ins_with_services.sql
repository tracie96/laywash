CREATE FUNCTION public.save_tagged_check_ins_with_services(entries jsonb)
RETURNS jsonb
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
    entry jsonb;
    check_in_input public.car_check_ins%ROWTYPE;
    service_input public.check_in_services%ROWTYPE;
    saved_check_in public.car_check_ins%ROWTYPE;
    saved_tag_number text;
    saved_rows jsonb := '[]'::jsonb;
BEGIN
    -- Claim tags in the same order across requests to avoid lock inversions.
    FOR entry IN
        SELECT value FROM jsonb_array_elements(entries)
        ORDER BY (value #>> '{check_in,tag_id}')::uuid
    LOOP
        check_in_input := jsonb_populate_record(NULL::public.car_check_ins, entry->'check_in');
        service_input := jsonb_populate_record(NULL::public.check_in_services, entry->'service');

        IF check_in_input.tag_id IS NULL OR service_input.service_id IS NULL THEN
            RAISE SQLSTATE 'PT400' USING MESSAGE = 'Choose a tag and a service for each check-in.';
        END IF;

        INSERT INTO public.car_check_ins (
            customer_id, license_plate, vehicle_type, wash_type,
            vehicle_color, vehicle_model, vehicle_make, remarks, valuable_items,
            assigned_washer_id, tag_id, assigned_admin_id, estimated_completion_time,
            total_amount, user_code, passcode, reason
        ) VALUES (
            check_in_input.customer_id, check_in_input.license_plate, check_in_input.vehicle_type,
            check_in_input.wash_type, check_in_input.vehicle_color, check_in_input.vehicle_model,
            check_in_input.vehicle_make, check_in_input.remarks, check_in_input.valuable_items,
            check_in_input.assigned_washer_id, check_in_input.tag_id, check_in_input.assigned_admin_id,
            check_in_input.estimated_completion_time, check_in_input.total_amount, check_in_input.user_code,
            check_in_input.passcode, check_in_input.reason
        ) RETURNING * INTO saved_check_in;

        BEGIN
            INSERT INTO public.check_in_services (check_in_id, service_id, service_name, price, duration)
            VALUES (saved_check_in.id, service_input.service_id, service_input.service_name,
                    service_input.price, service_input.duration);
        EXCEPTION WHEN foreign_key_violation THEN
            RAISE SQLSTATE 'PT422' USING MESSAGE = 'A selected service no longer exists.',
                DETAIL = service_input.service_id::text;
        END;

        SELECT tag_number INTO STRICT saved_tag_number
        FROM public.worker_tags WHERE id = saved_check_in.tag_id;

        saved_rows := saved_rows || jsonb_build_array(
            to_jsonb(saved_check_in) || jsonb_build_object('tag_number', saved_tag_number)
        );
    END LOOP;

    RETURN saved_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.save_tagged_check_ins_with_services(jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_tagged_check_ins_with_services(jsonb) TO service_role;
