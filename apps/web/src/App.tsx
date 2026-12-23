import {
  ActionMessage,
  AppShell,
  AuthDivider,
  AuthScreen,
  Button,
  Field,
  FormActions,
  Inline,
  Input,
  LoadingState,
  Page,
  ResourceList,
  SecretReveal,
  Select,
  SettingsPage,
  SettingsSection,
  SiteFooter,
  SiteHeader,
  SiteShell,
  DocsPage,
  Prose,
  Stack,
  TextLink,
} from "@shcallaway/gui";
import { Link2, Settings as SettingsIcon } from "@shcallaway/gui/icons";
import { isPresent } from "@warp/shared";
import { type SubmitEvent, useCallback, useEffect, useState } from "react";
import { z } from "zod";

import { AutoLinkSettings } from "./AutoLinkSettings";
import { api, API_URL, send } from "./lib/api";
import { authClient, useListOrganizations, useSession } from "./lib/auth";
import { LinkList } from "./LinkList";

const params = new URLSearchParams(location.search);
const inviteId = /^\/accept-invitation\/([A-Za-z0-9_-]+)$/.exec(
  location.pathname,
)?.[1];

function callbackUrl() {
  const next = params.get("next");
  if (next !== null && next !== "") {
    try {
      const url = new URL(next, location.origin);
      if (
        url.origin === new URL(API_URL).origin &&
        url.pathname.startsWith("/w/")
      )
        return url.href;
    } catch {
      // Fall back to the dashboard for malformed return URLs.
    }
  }
  return inviteId !== undefined
    ? `${location.origin}/accept-invitation/${inviteId}`
    : location.origin;
}

const configSchema = z.object({
  oidc: z.object({ id: z.string(), label: z.string() }).nullable(),
  allowSignups: z.boolean(),
});
const tokensSchema = z.object({
  tokens: z.array(z.object({ id: z.string(), name: z.string() })),
});
const createdTokenSchema = z.object({ token: z.string() });

function field(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Request failed";
}

function useAction() {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  async function execute(task: () => Promise<void>) {
    setBusy(true);
    setStatus("");
    try {
      await task();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }
  function run(task: () => Promise<void>) {
    execute(task).catch(console.error);
  }
  return { status, setStatus, busy, run };
}

function SignIn() {
  const action = useAction();
  const [config, setConfig] = useState<z.infer<typeof configSchema>>();
  const oidc = config?.oidc;
  const signupsClosed = config?.allowSignups === false;
  useEffect(() => {
    api("/api/config", configSchema)
      .then(setConfig)
      .catch(() => {
        setConfig(undefined);
      });
  }, []);
  return (
    <AuthScreen title="Sign in">
      {params.has("error") && (
        <ActionMessage tone="error">
          {params.get("error") === "new_user_signup_disabled"
            ? "New sign-ups are closed on this server."
            : "SSO sign-in failed. Try again."}
        </ActionMessage>
      )}
      {oidc && (
        <>
          <Button
            type="button"
            variant="outline"
            disabled={action.busy}
            onClick={() => {
              action.run(async () => {
                const { error } = await authClient.signIn.social({
                  provider: oidc.id,
                  callbackURL: callbackUrl(),
                  errorCallbackURL: `${location.origin}/login`,
                });
                if (error)
                  throw new Error(error.message ?? "SSO sign-in failed");
              });
            }}
          >
            {oidc.label}
          </Button>
          <AuthDivider />
        </>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const email = field(new FormData(event.currentTarget), "email");
          action.run(async () => {
            const { error } = await authClient.signIn.magicLink({
              email,
              callbackURL: callbackUrl(),
            });
            if (error)
              throw new Error(error.message ?? "Could not send a sign-in link");
            action.setStatus(
              signupsClosed
                ? "New sign-ups are closed on this server. If you already have an account, check your email for a sign-in link."
                : "Check your email for a sign-in link.",
            );
          });
        }}
      >
        <Stack>
          <Field label="Email">
            <Input type="email" name="email" required />
          </Field>
          <FormActions
            submitLabel="Send sign-in link"
            submitting={action.busy}
          />
        </Stack>
      </form>
      {action.status && (
        <ActionMessage tone="notice">{action.status}</ActionMessage>
      )}
    </AuthScreen>
  );
}

function Invitation({ id }: { id: string }) {
  const action = useAction();
  return (
    <Page
      title="Organization invitation"
      action={
        <Button
          disabled={action.busy}
          type="button"
          onClick={() => {
            action.run(async () => {
              const { error } = await authClient.organization.acceptInvitation({
                invitationId: id,
              });
              if (error)
                throw new Error(
                  error.message ?? "Could not accept the invitation",
                );
              location.assign("/");
            });
          }}
        >
          Accept invitation
        </Button>
      }
    >
      {action.status && (
        <ActionMessage tone="error">{action.status}</ActionMessage>
      )}
    </Page>
  );
}

type Org = { id: string; name: string };

function TokensSection({
  tokens,
  refreshTokens,
}: {
  tokens: { id: string; name: string }[];
  refreshTokens: () => Promise<void>;
}) {
  const [token, setToken] = useState("");
  const tokenAction = useAction();
  return (
    <SettingsSection title="API tokens">
      <Stack>
        {tokens.length > 0 && (
          <ResourceList
            aria-label="API tokens"
            items={tokens.map(({ id, name }) => ({
              id,
              title: name,
              menu: [
                {
                  label: "Revoke",
                  onSelect: () => {
                    tokenAction.run(async () => {
                      await send(`/api/tokens/${id}`, { method: "DELETE" });
                      setToken("");
                      await refreshTokens();
                    });
                  },
                  confirm: {
                    title: `Revoke ${name}?`,
                    confirmLabel: "Revoke",
                  },
                },
              ],
            }))}
          />
        )}
        {token && (
          <SecretReveal
            value={token}
            title="Copy this token now"
            description="It is shown only once."
            label="API token"
          />
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const element = event.currentTarget;
            tokenAction.run(async () => {
              const result = await api("/api/tokens", createdTokenSchema, {
                method: "POST",
                body: JSON.stringify({ name: field(form, "name") }),
              });
              setToken(result.token);
              element.reset();
              await refreshTokens();
            });
          }}
        >
          <Stack>
            <Field label="Token name">
              <Input name="name" required />
            </Field>
            <FormActions
              submitLabel="Create token"
              submitting={tokenAction.busy}
            />
          </Stack>
        </form>
        {tokenAction.status && (
          <ActionMessage tone="error">{tokenAction.status}</ActionMessage>
        )}
      </Stack>
    </SettingsSection>
  );
}

function OrganizationsSection({ orgs }: { orgs: Org[] }) {
  const orgAction = useAction();
  function createOrg(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const element = event.currentTarget;
    orgAction.run(async () => {
      const { error } = await authClient.organization.create({
        name: field(form, "name"),
        slug: field(form, "slug"),
      });
      if (error)
        throw new Error(error.message ?? "Could not create the organization");
      element.reset();
      orgAction.setStatus("Organization created.");
    });
  }
  return (
    <SettingsSection title="Organizations">
      <Stack>
        {orgs.length > 0 && (
          <ResourceList
            aria-label="Organizations"
            items={orgs.map((org) => ({ id: org.id, title: org.name }))}
          />
        )}
        <form onSubmit={createOrg}>
          <Stack>
            <Field label="Name">
              <Input name="name" required />
            </Field>
            <Field
              label="Organization slug"
              hint="Lowercase letters, numbers and dashes."
            >
              <Input name="slug" pattern="[a-z0-9\-]+" required />
            </Field>
            <FormActions
              submitLabel="Create organization"
              submitting={orgAction.busy}
            />
          </Stack>
        </form>
        {orgAction.status && (
          <ActionMessage
            tone={
              orgAction.status === "Organization created." ? "notice" : "error"
            }
          >
            {orgAction.status}
          </ActionMessage>
        )}
      </Stack>
    </SettingsSection>
  );
}

function InviteSection({ orgs }: { orgs: Org[] }) {
  const inviteAction = useAction();
  return (
    <SettingsSection title="Invite a teammate">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const element = event.currentTarget;
          inviteAction.run(async () => {
            const { error } = await authClient.organization.inviteMember({
              organizationId: field(form, "orgId"),
              email: field(form, "email"),
              role: "member",
            });
            if (error)
              throw new Error(error.message ?? "Could not send the invitation");
            element.reset();
            inviteAction.setStatus("Invitation sent.");
          });
        }}
      >
        <Stack>
          <Field label="Organization">
            <Select name="orgId">
              {orgs.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Email">
            <Input type="email" name="email" required />
          </Field>
          <FormActions
            submitLabel="Send invitation"
            submitting={inviteAction.busy}
          />
          {inviteAction.status && (
            <ActionMessage
              tone={
                inviteAction.status === "Invitation sent." ? "notice" : "error"
              }
            >
              {inviteAction.status}
            </ActionMessage>
          )}
        </Stack>
      </form>
    </SettingsSection>
  );
}

function Settings() {
  const organizations = useListOrganizations();
  const orgs = organizations.data ?? [];
  const [loadError, setLoadError] = useState("");
  const [tokens, setTokens] = useState<{ id: string; name: string }[]>([]);

  const refreshTokens = useCallback(async () => {
    setTokens((await api("/api/tokens", tokensSchema)).tokens);
  }, []);
  useEffect(() => {
    refreshTokens().catch((err: unknown) => {
      setLoadError(errorMessage(err));
    });
  }, [refreshTokens]);

  return (
    <SettingsPage title="Settings">
      {loadError && (
        <Stack gap="sm">
          <ActionMessage tone="error">{loadError}</ActionMessage>
          <Inline>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setLoadError("");
                refreshTokens().catch((err: unknown) => {
                  setLoadError(errorMessage(err));
                });
              }}
            >
              Retry
            </Button>
          </Inline>
        </Stack>
      )}
      <TokensSection tokens={tokens} refreshTokens={refreshTokens} />
      <OrganizationsSection orgs={orgs} />
      {orgs.length > 0 && <InviteSection orgs={orgs} />}
      <AutoLinkSettings />
    </SettingsPage>
  );
}

function ExtensionGuide() {
  return (
    <SiteShell
      header={<SiteHeader brand={<TextLink href="/">warp</TextLink>} />}
      footer={<SiteFooter>Warp</SiteFooter>}
    >
      <DocsPage title="Warp Chrome extension">
        <Prose>
          <section>
            <h2>Connect your browser</h2>
            <p>
              Build the extension from the Warp source checkout with{" "}
              <code>bun run build:extension</code>. Load{" "}
              <code>extension/dist</code> under Developer mode in{" "}
              <code>chrome://extensions</code>.
            </p>
            <p>
              In extension options, set Server URL to this dashboard’s origin.
              Set API URL only if the API is on a separate origin. Click Connect
              and sign in here in the same browser profile.
            </p>
          </section>
          <section>
            <h2>Open a shortcut</h2>
            <p>
              Try <code>http://go/example</code> or{" "}
              <code>http://w/example</code>. Type <kbd>w</kbd> then Space for
              autocomplete.
            </p>
          </section>
          <section>
            <h2>Optional permissions</h2>
            <p>
              Allow browsing history to discover frequent pages and improve
              re-roll suggestions. Warp receives only shortlisted candidates.
            </p>
            <p>
              Allow page feedback to see which link matched and where re-roll
              takes you.
            </p>
          </section>
          <p>
            <a href="/">Open Warp</a>
          </p>
        </Prose>
      </DocsPage>
    </SiteShell>
  );
}

function crumbs(path: string) {
  if (inviteId !== undefined) return [{ label: "Organization invitation" }];
  return [{ label: path === "/settings" ? "Settings" : "Links" }];
}

function Signed({
  session,
}: {
  session: { user: { name?: string | null; email?: string | null } };
}) {
  const action = useAction();
  const path = location.pathname;
  return (
    <AppShell
      brand={{ name: "warp", to: "/" }}
      nav={[
        {
          items: [
            {
              href: "/",
              label: "Links",
              icon: <Link2 />,
              active: path !== "/settings",
            },
            {
              href: "/settings",
              label: "Settings",
              icon: <SettingsIcon />,
              active: path === "/settings",
            },
          ],
        },
      ]}
      user={{
        ...(isPresent(session.user.name) ? { name: session.user.name } : {}),
        email: isPresent(session.user.email) ? session.user.email : "",
        onSignOut: () => {
          action.run(async () => {
            const { error: signOutError } = await authClient.signOut();
            if (signOutError)
              throw new Error(signOutError.message ?? "Could not sign out");
          });
        },
      }}
      breadcrumb={crumbs(path)}
    >
      {action.status && (
        <ActionMessage tone="error">{action.status}</ActionMessage>
      )}
      <PageContent invitation={inviteId} path={path} />
    </AppShell>
  );
}

function PageContent({
  invitation,
  path,
}: {
  invitation: string | undefined;
  path: string;
}) {
  if (invitation !== undefined) return <Invitation id={invitation} />;
  if (path === "/settings") return <Settings />;
  return <Links />;
}

function Links() {
  const orgs = useListOrganizations().data ?? [];
  return <LinkList orgs={orgs} />;
}

export function App() {
  const { data: session, isPending, error } = useSession();
  if (location.pathname === "/extension") return <ExtensionGuide />;
  if (isPending) return <LoadingState />;
  if (error) return <ActionMessage tone="error">{error.message}</ActionMessage>;
  if (!session) return <SignIn />;
  return <Signed session={session} />;
}
