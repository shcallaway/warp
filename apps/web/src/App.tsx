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
  const [oidc, setOidc] = useState<{ id: string; label: string } | null>(null);
  useEffect(() => {
    void api<{ oidc: typeof oidc }>("/api/config")
      .then(({ oidc }) => setOidc(oidc))
      .catch(() => {});
  }, []);
  return (
    <section>
      <h2>Sign in</h2>
      {params.has("error") && (
        <p role="alert">SSO sign-in failed. Try again.</p>
      )}
      {oidc && (
        <button
          type="button"
          className="secondary"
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
        </button>
      )}
      <form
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
            action.setStatus("Check your email for a sign-in link.");
          });
        }}
      >
        <label>
          Email
          <input type="email" name="email" required />
        </label>
        <button disabled={action.busy} type="submit">
          Send sign-in link
        </button>
      </form>
      <p role="status">{action.status}</p>
    </section>
  );
}

function Invitation({ id }: { id: string }) {
  const action = useAction();
  return (
    <section>
      <h2>Organization invitation</h2>
      <button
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
      </button>
      <p role="status">{action.status}</p>
    </section>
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
      <p role="status">{loadError}</p>
      <LinkList orgs={orgs} />
      <section>
        <h2>API tokens</h2>
        <form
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
          <label>
            Token name
            <input name="name" required />
          </label>
          <button disabled={tokenAction.busy} type="submit">
            Create token
          </button>
        </form>
        {token && (
          <label>
            Copy this token now. It is shown only once.
            <input
              value={token}
              readOnly
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
        )}
        <p role="status">{tokenAction.status}</p>
        <ul>
          {tokens.map(({ id, name }) => (
            <li key={id}>
              <span>{name}</span>
              <button
                className="secondary"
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
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2>Organizations</h2>
        {orgs.length > 0 && (
          <ul>
            {orgs.map((org) => (
              <li key={org.id}>
                <span>{org.name}</span>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={createOrg}>
          <label>
            Name
            <input name="name" required />
          </label>
          <label>
            Organization slug
            <input name="slug" pattern="[a-z0-9\-]+" required />
          </label>
          <button disabled={orgAction.busy} type="submit">
            Create organization
          </button>
        </form>
        {orgs.length > 0 && (
          <form
            className="invite"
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
            <label>
              Organization
              <select name="orgId">
                {orgs.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Invite by email
              <input type="email" name="email" required />
            </label>
            <button disabled={orgAction.busy} type="submit">
              Send invitation
            </button>
          </form>
        )}
        <p role="status">{orgAction.status}</p>
      </section>
      <AutoLinkSettings />
    </>
  );
}

function ExtensionGuide() {
  return (
    <main>
      <header>
        <h1>Warp Chrome extension</h1>
      </header>
      <section>
        <h2>Connect your browser</h2>
        <p>
          Build the extension from the Warp source checkout with{" "}
          <code>bun run build:extension</code>. Load <code>extension/dist</code>{" "}
          under Developer mode in <code>chrome://extensions</code>.
        </p>
        <p>
          In extension options, set Server URL to this dashboard’s origin. Set
          API URL only if the API is on a separate origin. Click Connect and
          sign in here in the same browser profile.
        </p>
      </section>
      <section>
        <h2>Open a shortcut</h2>
        <p>
          Try <code>http://go/example</code> or <code>http://w/example</code>.
          Type <kbd>w</kbd> then Space for autocomplete.
        </p>
      </section>
      <section>
        <h2>Optional permissions</h2>
        <p>
          Allow browsing history to discover frequent pages and improve re-roll
          suggestions. Warp receives only shortlisted candidates.
        </p>
        <p>
          Allow page feedback to see which link matched and where re-roll takes
          you.
        </p>
      </section>
      <p>
        <a href="/">Open Warp</a>
      </p>
    </main>
  );
}

export function App() {
  const { data: session, isPending, error } = useSession();
  const action = useAction();
  if (location.pathname === "/extension") return <ExtensionGuide />;
  return (
    <main>
      <header>
        <h1>warp</h1>
        {session && (
          <button
            className="secondary"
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
          </button>
        )}
      </header>
      {action.status && <p role="status">{action.status}</p>}
      {isPending ? (
        <p role="status">Loading…</p>
      ) : error ? (
        <p role="alert">{error.message ?? "Could not load session"}</p>
      ) : !session ? (
        <SignIn />
      ) : inviteId ? (
        <Invitation id={inviteId} />
      ) : (
        <Dashboard />
      )}
    </main>
  );
}
