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
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { AutoLinkSettings } from "./AutoLinkSettings";
import { LinkList } from "./LinkList";
import { api, API_URL } from "./lib/api";
import { authClient, useListOrganizations, useSession } from "./lib/auth";

const params = new URLSearchParams(location.search);
const inviteId = /^\/accept-invitation\/([A-Za-z0-9_-]+)$/.exec(
  location.pathname,
)?.[1];

function callbackUrl() {
  const next = params.get("next");
  if (next) {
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
  return inviteId
    ? `${location.origin}/accept-invitation/${inviteId}`
    : location.origin;
}

function field(form: FormData, name: string) {
  return String(form.get(name) ?? "").trim();
}

function useAction() {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(task: () => Promise<void>) {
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
  return { status, setStatus, busy, run };
}

function SignIn() {
  const action = useAction();
  const [config, setConfig] = useState<{
    oidc: { id: string; label: string } | null;
    allowSignups: boolean;
  }>();
  const oidc = config?.oidc;
  const signupsClosed = config?.allowSignups === false;
  useEffect(() => {
    void api<NonNullable<typeof config>>("/api/config")
      .then(setConfig)
      .catch(() => {});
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
            onClick={() =>
              void action.run(async () => {
                const { error } = await authClient.signIn.social({
                  provider: oidc.id as "google",
                  callbackURL: callbackUrl(),
                  errorCallbackURL: `${location.origin}/login`,
                });
                if (error)
                  throw new Error(error.message ?? "SSO sign-in failed");
              })
            }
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
          void action.run(async () => {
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
        onClick={() =>
          void action.run(async () => {
            const { error } = await authClient.organization.acceptInvitation({
              invitationId: id,
            });
            if (error)
              throw new Error(
                error.message ?? "Could not accept the invitation",
              );
            location.assign("/");
          })
        }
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
    setTokens(
      (await api<{ tokens: { id: string; name: string }[] }>("/api/tokens"))
        .tokens,
    );
  }, []);
  useEffect(() => {
    void refreshTokens().catch((err: Error) => setLoadError(err.message));
  }, [refreshTokens]);

  function createOrg(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const element = event.currentTarget;
    void orgAction.run(async () => {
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
              void tokenAction.run(async () => {
                const result = await api<{ token: string }>("/api/tokens", {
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
            <div className="grid">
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
                      onClick={() => setRevoking({ id, name })}
                    >
                      Revoke
                    </Button>
                  </ListRowActions>
                </ListRow>
              ))}
            </div>
          )}
        </div>
      </SettingsSection>
      <SettingsSection title="Organizations">
        <div className="grid gap-6">
          {orgs.length > 0 && (
            <div className="grid">
              {orgs.map((org) => (
                <ListRow key={org.id} interactive={false}>
                  <ListRowContent>
                    <ListRowTitle>{org.name}</ListRowTitle>
                  </ListRowContent>
                </ListRow>
              ))}
            </div>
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
                void orgAction.run(async () => {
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
          void tokenAction.run(async () => {
            await api(`/api/tokens/${target.id}`, { method: "DELETE" });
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
  if (inviteId) return [{ label: "Organization invitation" }];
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
        name: session.user.name ?? undefined,
        email: session.user.email ?? undefined,
        onSignOut: () =>
          void action.run(async () => {
            const { error: signOutError } = await authClient.signOut();
            if (signOutError)
              throw new Error(signOutError.message ?? "Could not sign out");
          }),
      }}
      breadcrumb={crumbs(path)}
    >
      {action.status && (
        <ActionMessage tone="error">{action.status}</ActionMessage>
      )}
      {inviteId ? (
        <Invitation id={inviteId} />
      ) : path === "/settings" ? (
        <Settings />
      ) : (
        <Links />
      )}
    </AppShell>
  );
}

function Links() {
  const orgs = useListOrganizations().data ?? [];
  return <LinkList orgs={orgs} />;
}

export function App() {
  const { data: session, isPending, error } = useSession();
  if (location.pathname === "/extension") return <ExtensionGuide />;
  if (isPending) return <LoadingState />;
  if (error)
    return (
      <ActionMessage tone="error">
        {error.message ?? "Could not load session"}
      </ActionMessage>
    );
  if (!session) return <SignIn />;
  return <Signed session={session} />;
}
