import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { createUserFromSession } from './authUtils';
import { handlePostAuthRedirect } from './postAuthRedirect';
import { saveAuthCache } from './authCache';
import { useProfileStore } from '@client/store/profileStore';
import type { IAuthState } from './types';
import { completeAccountSetup } from '@client/utils/account-setup';
import { fetchCurrentUser } from '@client/utils/current-user';
import { bridgeBrowserSession } from '@client/utils/native-session-bridge';

const PROFILE_FETCH_TIMEOUT = 1500;

interface IAuthSession {
  session: Session;
  role: 'user' | 'admin';
  isFetchingRole: boolean;
}

export function createAuthStateHandler(
  getState: () => IAuthState,
  setState: (state: Partial<IAuthState>) => void
): (event: AuthChangeEvent, session: Session | null) => Promise<void> {
  let activeSession: IAuthSession | null = null;

  return async (event, session) => {
    if (event === 'SIGNED_OUT' || !session) {
      activeSession = null;
      setState({ user: null, isAuthenticated: false, isLoading: false });
      saveAuthCache(null);
      useProfileStore.getState().reset();
      return;
    }

    bridgeBrowserSession(session.access_token);
    const wasAuthenticated = getState().isAuthenticated;
    if (!activeSession || activeSession.session.user.id !== session.user.id) {
      activeSession = { session, role: 'user', isFetchingRole: false };
    }
    const identity = activeSession;
    identity.session = session;
    setState({
      user: createUserFromSession(session, identity.role),
      isAuthenticated: true,
      isLoading: false,
    });

    if (!identity.isFetchingRole) {
      identity.isFetchingRole = true;
      void fetchCurrentUser(session.access_token, AbortSignal.timeout(PROFILE_FETCH_TIMEOUT))
        .then(data => {
          if (
            activeSession !== identity ||
            !getState().isAuthenticated ||
            data.userId !== session.user.id
          )
            return;
          identity.role = data.profile?.role ?? 'user';
          const user = createUserFromSession(identity.session, identity.role);
          setState({ user });
          saveAuthCache(user);
        })
        .catch(error => {
          if (activeSession === identity) console.warn('Failed to fetch user profile role:', error);
        })
        .finally(() => {
          identity.isFetchingRole = false;
        });
    }

    if (event === 'SIGNED_IN' && !wasAuthenticated && typeof window !== 'undefined') {
      try {
        await completeAccountSetup(session.access_token);
        if (activeSession === identity) await handlePostAuthRedirect();
      } catch {
        // The initiating auth action or auth completion page owns the user-visible error.
      }
    }
  };
}
