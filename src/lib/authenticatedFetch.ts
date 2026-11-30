import { supabase } from './supabase';

export async function authenticatedFetch(url: string, options?: RequestInit) {
  const target = new URL(url, window.location.origin);
  if (target.origin !== window.location.origin) {
    throw new Error('Authenticated requests must stay on the app origin.');
  }

  const { data: { session } } = await supabase.auth.getSession();
  const headers = new Headers(options?.headers);

  if (session) {
    headers.set('Authorization', `Bearer ${session.access_token}`);
  }

  return fetch(target, { ...options, headers });
}
