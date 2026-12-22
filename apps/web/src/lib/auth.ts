import {
  magicLinkClient,
  organizationClient,
} from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";

import { API_URL } from "./api";

export const authClient = createAuthClient({
  baseURL: `${API_URL}/auth`,
  plugins: [magicLinkClient(), organizationClient()],
});

export const { useSession, signOut, useListOrganizations } = authClient;
