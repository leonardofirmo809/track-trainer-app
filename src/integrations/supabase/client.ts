import { createClient } from '@supabase/supabase-js';
import type { Database } from './types';

// Browser Supabase client — configured from build-time Vite env ONLY.
// Single source, no runtime fallback, no chain: Vite resolves
// VITE_SUPABASE_URL/VITE_SUPABASE_PUBLISHABLE_KEY from exactly one file per
// build (.env.production for `npm run build`, .env.development.local for
// `npm run dev` — see docs/supabase-env-architecture.md), so there is
// nothing left to disambiguate at runtime. A missing value fails loudly
// here instead of silently resolving to the wrong project.
//
// Never import SUPABASE_SERVICE_ROLE_KEY here — this module ships to the
// browser. Server-side code uses client.server.ts instead.
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
  const missing = [
    ...(!SUPABASE_URL ? ['VITE_SUPABASE_URL'] : []),
    ...(!SUPABASE_PUBLISHABLE_KEY ? ['VITE_SUPABASE_PUBLISHABLE_KEY'] : []),
  ];
  throw new Error(
    `Missing Supabase environment variable(s): ${missing.join(', ')}. ` +
      'Set them in .env.development.local (dev) or .env.production (prod) before building — see docs/supabase-env-architecture.md.',
  );
}

// Import the supabase client like this:
// import { supabase } from "@/integrations/supabase/client";
export const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storage: typeof window !== 'undefined' ? localStorage : undefined,
    persistSession: true,
    autoRefreshToken: true,
  },
});
