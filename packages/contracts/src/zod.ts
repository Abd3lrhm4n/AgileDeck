import { z } from "zod";

// Zod otherwise probes `new Function("")` when building object schemas, which the web app's Content
// Security Policy blocks and reports. Schemas must import `z` from here so this runs before any is built.
z.config({ jitless: true });

export { z };
