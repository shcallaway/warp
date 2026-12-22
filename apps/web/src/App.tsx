import {
  ActionMessage,
  AppShell,
  AuthDivider,
  AuthScreen,
  Button,
  ConfirmDialog,
  CopyField,
  Field,
  Input,
  ListRow,
  ListRowActions,
  ListRowContent,
  ListRowTitle,
  DataList,
  DocsPage,
  LoadingState,
  Page,
  Prose,
  Select,
  SettingsPage,
  SettingsSection,
  SiteFooter,
  SiteHeader,
  SiteShell,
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
    <AuthScreen title="Sign in" cardClassName="space-y-4">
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
            className="w-full"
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
        className="grid gap-4"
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
        <Field label="Email">
          <Input type="email" name="email" required />
        </Field>
        <Button disabled={action.busy} type="submit" className="w-full">
          Send sign-in link
        </Button>
      </form>
      <ActionMessage tone="notice" className="empty:hidden">
        {action.status}
      </ActionMessage>
    </AuthScreen>
  );
}

function Invitation({ id }: { id: string }) {
  const action = useAction();
  return (
    <Page title="Organization invitation">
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
      <p role="status" className="empty:hidden">
        {action.status}
      </p>
    </Page>
  );
}

function Settings() {
  const organizations = useListOrganizations();
  const orgs = organizations.data ?? [];
  const [loadError, setLoadError] = useState("");
  const [token, setToken] = useState("");
  const [tokens, setTokens] = useState<{ id: string; name: string }[]>([]);
  const tokenAction = useAction();
  const orgAction = useAction();

  const refreshTokens = useCallback(async () => {
    setTokens((await api("/api/tokens", tokensSchema)).tokens);
  }, []);
  useEffect(() => {
    refreshTokens().catch((err: unknown) => {
      setLoadError(errorMessage(err));
    });
  }, [refreshTokens]);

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

  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(
    null,
  );

  return (
    <SettingsPage title="Settings">
      {loadError && <ActionMessage tone="error">{loadError}</ActionMessage>}
      <SettingsSection title="API tokens">
        <div className="grid gap-6">
          <form
            className="grid gap-4"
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
            <Field label="Token name">
              <Input name="name" required />
            </Field>
            <div>
              <Button disabled={tokenAction.busy} type="submit">
                Create token
              </Button>
            </div>
          </form>
          {token && (
            <Field label="Copy this token now. It is shown only once.">
              <CopyField value={token} label="API token" />
            </Field>
          )}
          <ActionMessage tone="notice" className="empty:hidden">
            {tokenAction.status}
          </ActionMessage>
          {tokens.length > 0 && (
            <DataList>
              {tokens.map(({ id, name }) => (
                <ListRow key={id} interactive={false}>
                  <ListRowContent>
                    <ListRowTitle>{name}</ListRowTitle>
                  </ListRowContent>
                  <ListRowActions>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      disabled={tokenAction.busy}
                      onClick={() => {
                        setRevoking({ id, name });
                      }}
                    >
                      Revoke
                    </Button>
                  </ListRowActions>
                </ListRow>
              ))}
            </DataList>
          )}
        </div>
      </SettingsSection>
      <SettingsSection title="Organizations">
        <div className="grid gap-6">
          {orgs.length > 0 && (
            <DataList>
              {orgs.map((org) => (
                <ListRow key={org.id} interactive={false}>
                  <ListRowContent>
                    <ListRowTitle>{org.name}</ListRowTitle>
                  </ListRowContent>
                </ListRow>
              ))}
            </DataList>
          )}
          <form onSubmit={createOrg} className="grid gap-4">
            <Field label="Name">
              <Input name="name" required />
            </Field>
            <Field label="Organization slug">
              <Input name="slug" pattern="[a-z0-9\-]+" required />
            </Field>
            <div>
              <Button disabled={orgAction.busy} type="submit">
                Create organization
              </Button>
            </div>
          </form>
          {orgs.length > 0 && (
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                const element = event.currentTarget;
                orgAction.run(async () => {
                  const { error } = await authClient.organization.inviteMember({
                    organizationId: field(form, "orgId"),
                    email: field(form, "email"),
                    role: "member",
                  });
                  if (error)
                    throw new Error(
                      error.message ?? "Could not send the invitation",
                    );
                  element.reset();
                  orgAction.setStatus("Invitation sent.");
                });
              }}
            >
              <Field label="Organization">
                <Select name="orgId">
                  {orgs.map((org) => (
                    <option key={org.id} value={org.id}>
                      {org.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Invite by email">
                <Input type="email" name="email" required />
              </Field>
              <div>
                <Button disabled={orgAction.busy} type="submit">
                  Send invitation
                </Button>
              </div>
            </form>
          )}
          <ActionMessage tone="notice" className="empty:hidden">
            {orgAction.status}
          </ActionMessage>
        </div>
      </SettingsSection>
      <AutoLinkSettings />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={`Revoke ${revoking?.name ?? "token"}?`}
        confirmLabel="Revoke"
        destructive
        onConfirm={() => {
          const target = revoking;
          setRevoking(null);
          if (!target) return;
          tokenAction.run(async () => {
            await send(`/api/tokens/${target.id}`, { method: "DELETE" });
            setToken("");
            await refreshTokens();
          });
        }}
      />
    </SettingsPage>
  );
}

function ExtensionGuide() {
  return (
    <SiteShell
      header={
        <SiteHeader
          brand={
            <a className="font-semibold" href="/">
              warp
            </a>
          }
        />
      }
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
        ...(isPresent(session.user.email) ? { email: session.user.email } : {}),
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
