ALTER TABLE public.worker_tags
    DROP CONSTRAINT worker_tags_tag_number_check,
    ADD CONSTRAINT worker_tags_number_format_check CHECK (tag_number ~ '^[0-9]{6,7}$');

-- Keep existing tag numbers for check-ins and archiving. New numbers must have six digits.
CREATE FUNCTION public.validate_new_worker_tag_number()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW.tag_number IS NOT DISTINCT FROM OLD.tag_number THEN
            RETURN NEW;
        END IF;
    END IF;

    IF NEW.tag_number !~ '^[0-9]{6}$' THEN
        RAISE check_violation USING MESSAGE = 'Worker tag numbers must have exactly six digits.';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER validate_new_worker_tag_number
BEFORE INSERT OR UPDATE OF tag_number ON public.worker_tags
FOR EACH ROW EXECUTE FUNCTION public.validate_new_worker_tag_number();

REVOKE ALL ON FUNCTION public.validate_new_worker_tag_number() FROM PUBLIC, anon, authenticated;
