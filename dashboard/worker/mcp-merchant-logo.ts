import type { McpServer } from "@modelcontextprotocol/server";
import { merchantLogoSchema, type MerchantLogo } from "./merchant-enrichment.ts";

export const LOGO_WRITE = "finance:logos:write";
export type SaveMerchantLogo = (logo: MerchantLogo) => Promise<boolean>;

export function registerMerchantLogoTool(
  mcp: McpServer,
  scopes: readonly string[],
  dashboardAccess: boolean,
  saveMerchantLogo: SaveMerchantLogo,
) {
  if (!dashboardAccess || !scopes.includes(LOGO_WRITE)) return;
  mcp.registerTool(
    "upload_merchant_logo",
    {
      title: "Upload merchant logo",
      description: "Save or replace the logo for an existing merchant. Only accepts PNG bytes, never fetches a URL.",
      inputSchema: merchantLogoSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { securitySchemes: [{ type: "oauth2", scopes: [LOGO_WRITE] }] },
    },
    async (logo) => {
      if (!(await saveMerchantLogo(logo)))
        return {
          isError: true,
          content: [{ type: "text", text: "Unknown merchant key; no logo was saved." }],
        };
      return { content: [{ type: "text", text: "Merchant logo saved." }] };
    },
  );
}
