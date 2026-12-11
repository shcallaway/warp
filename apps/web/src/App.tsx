import {
  AppFrame,
  AppPage,
  AuthScreen,
  Button,
  CopyField,
  Field,
  Input,
  LoadingState,
  Select,
  SettingsSection,
} from "@shcallaway/gui";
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
    <AuthScreen title="Sign in" className="flex-1" cardClassName="space-y-4">
      {params.has("error") && (
        <p role="alert" className="text-status-danger">
          {params.get("error") === "new_user_signup_disabled"
            ? "New sign-ups are closed on this server."
            : "SSO sign-in failed. Try again."}
        </p>
      )}
      {oidc && (
        <Button
          type="button"
          className="w-full"
          disabled={action.busy}
          onClick={() =>
            void action.run(async () => {
              const { error } = await authClient.signIn.social({
                provider: oidc.id as "google",
                callbackURL: callbackUrl(),
                errorCallbackURL: `${location.origin}/login`,
              });
              if (error) throw new Error(error.message ?? "SSO sign-in failed");
            })
          }
        >
          {oidc.label}
        </Button>
      )}
      <form
        className="grid gap-3"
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
        <Button
          variant={oidc ? "outline" : "default"}
          disabled={action.busy}
          type="submit"
        >
          Send sign-in link
        </Button>
      </form>
      <p role="status" className="empty:hidden">
        {action.status}
      </p>
    </AuthScreen>
  );
}

function Invitation({ id }: { id: string }) {
  const action = useAction();
  return (
    <AppPage title="Organization invitation">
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
    </AppPage>
  );
}

function Dashboard() {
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

  return (
    <>
      <LinkList orgs={orgs} />
      <div className="mx-auto grid w-full max-w-5xl gap-10 px-4 pb-12 sm:px-6">
        {loadError && (
          <p role="status" className="text-status-danger">
            {loadError}
          </p>
        )}
        <SettingsSection title="API tokens">
          <form
            className="grid max-w-md justify-items-start gap-3 [&>div]:w-full"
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
            <Button disabled={tokenAction.busy} type="submit">
              Create token
            </Button>
          </form>
          {token && (
            <Field label="Copy this token now. It is shown only once.">
              <CopyField value={token} label="API token" />
            </Field>
          )}
          <p role="status" className="empty:hidden">
            {tokenAction.status}
          </p>
          <ul className="max-w-md space-y-1">
            {tokens.map(({ id, name }) => (
              <li key={id} className="flex items-center justify-between gap-3">
                <span>{name}</span>
                <Button
                  variant="ghost"
                  type="button"
                  disabled={tokenAction.busy}
                  onClick={() => {
                    if (!confirm(`Revoke ${name}?`)) return;
                    void tokenAction.run(async () => {
                      await api(`/api/tokens/${id}`, { method: "DELETE" });
                      setToken("");
                      await refreshTokens();
                    });
                  }}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        </SettingsSection>
        <SettingsSection title="Organizations">
          {orgs.length > 0 && (
            <ul className="max-w-md space-y-1">
              {orgs.map((org) => (
                <li key={org.id}>
                  <span>{org.name}</span>
                </li>
              ))}
            </ul>
          )}
          <form
            onSubmit={createOrg}
            className="grid max-w-md justify-items-start gap-3 [&>div]:w-full"
          >
            <Field label="Name">
              <Input name="name" required />
            </Field>
            <Field label="Organization slug">
              <Input name="slug" pattern="[a-z0-9\-]+" required />
            </Field>
            <Button disabled={orgAction.busy} type="submit">
              Create organization
            </Button>
          </form>
          {orgs.length > 0 && (
            <form
              className="mt-4 grid max-w-md justify-items-start gap-3 [&>div]:w-full"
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
              <Button disabled={orgAction.busy} type="submit">
                Send invitation
              </Button>
            </form>
          )}
          <p role="status" className="empty:hidden">
            {orgAction.status}
          </p>
        </SettingsSection>
        <AutoLinkSettings />
      </div>
    </>
  );
}

function ExtensionGuide() {
  return (
    <AppFrame brand="warp">
      <AppPage title="Warp Chrome extension" className="mx-auto max-w-3xl">
        <div className="grid gap-6 [&_h2]:mb-2 [&_h2]:font-semibold">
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
        </div>
      </AppPage>
    </AppFrame>
  );
}

export function App() {
  const { data: session, isPending, error } = useSession();
  const action = useAction();
  if (location.pathname === "/extension") return <ExtensionGuide />;
  return (
    <AppFrame
      brand="warp"
      account={
        session ? (
          <Button
            variant="ghost"
            disabled={action.busy}
            type="button"
            onClick={() =>
              void action.run(async () => {
                const { error: signOutError } = await authClient.signOut();
                if (signOutError)
                  throw new Error(signOutError.message ?? "Could not sign out");
              })
            }
          >
            Sign out
          </Button>
        ) : undefined
      }
    >
      {action.status && (
        <p role="status" className="empty:hidden">
          {action.status}
        </p>
      )}
      {isPending ? (
        <LoadingState />
      ) : error ? (
        <p role="alert" className="text-status-danger">
          {error.message ?? "Could not load session"}
        </p>
      ) : !session ? (
        <SignIn />
      ) : inviteId ? (
        <Invitation id={inviteId} />
      ) : (
        <Dashboard />
      )}
    </AppFrame>
  );
}
