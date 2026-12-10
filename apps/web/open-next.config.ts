import { defineCloudflareConfig } from "@opennextjs/cloudflare";

// No incremental cache is configured: the app has no ISR/data cache, and room pages are rendered per request.
export default defineCloudflareConfig();
