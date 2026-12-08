-- Browser roles inherit the default PUBLIC grant even after named revocations.
REVOKE EXECUTE ON FUNCTION public.decrement_credits(uuid, integer)
  FROM PUBLIC, anon, authenticated;
