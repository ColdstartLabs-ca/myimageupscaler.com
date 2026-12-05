-- Preserve signed-in reads while browser clients migrate to the account API.
REVOKE EXECUTE ON FUNCTION public.get_user_data(uuid) FROM PUBLIC, anon;
