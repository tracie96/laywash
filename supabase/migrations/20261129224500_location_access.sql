CREATE POLICY "Active users can view locations"
ON public.locations FOR SELECT TO authenticated
USING (
    EXISTS (
        SELECT 1 FROM public.users
        WHERE id = (SELECT auth.uid()) AND is_active
    )
);

CREATE POLICY "Active super admins can create locations"
ON public.locations FOR INSERT TO authenticated
WITH CHECK (
    EXISTS (
        SELECT 1 FROM public.users
        WHERE id = (SELECT auth.uid()) AND is_active AND role = 'super_admin'
    )
);

CREATE POLICY "Active super admins can update locations"
ON public.locations FOR UPDATE TO authenticated
USING (
    EXISTS (
        SELECT 1 FROM public.users
        WHERE id = (SELECT auth.uid()) AND is_active AND role = 'super_admin'
    )
);
