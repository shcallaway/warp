import { MAX_DESCRIPTION_LENGTH } from "@warp/shared/constants";
import type { Link } from "@warp/shared";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { api, API_URL } from "./lib/api";

type Org = { id: string; name: string };
type Scope = "personal" | "team";
type Sort = "slug" | "hits" | "recent";
type Editor = { link: Link } | { slug: string; url?: string };
const slugOrder = new Intl.Collator(undefined, { numeric: true });
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const exactDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const numberFormat = new Intl.NumberFormat();

export function LinkList({ orgs }: { orgs: Org[] }) {
  const [links, setLinks] = useState<Link[] | null>(null);
  const [error, setError] = useState("");
  const [scope, setScope] = useState<Scope>("personal");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("slug");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [request] = useState(() => {
    const params = new URLSearchParams(location.search);
    return {
      edit: params.get("edit"),
      slug: params.get("slug"),
      url: params.get("url"),
      create: location.pathname === "/new" || params.has("slug"),
    };
  });
  const tabRefs = useRef<Partial<Record<Scope, HTMLButtonElement | null>>>({});
  const newButton = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    void api<{ links: Link[] }>("/api/links")
      .then(({ links }) => {
        if (!active) return;
        setLinks(links);
        if (request.edit) {
          const link =
            links.find((item) => item.id === request.edit) ??
            links.find((item) => item.slug === request.edit);
          if (!link) setError("That link could not be found.");
          else {
            setScope(link.org ? "team" : "personal");
            setEditor({ link });
          }
        } else if (request.create)
          setEditor({
            slug: request.slug ?? "",
            url: request.url ?? undefined,
          });
        if (request.create || request.edit) {
          const url = new URL(location.href);
          url.pathname = "/";
          url.searchParams.delete("edit");
          url.searchParams.delete("slug");
          url.searchParams.delete("url");
          history.replaceState(history.state, "", url);
        }
      })
      .catch((err: Error) => {
        if (active) setError(err.message);
      });
    return () => {
      active = false;
    };
  }, [request]);

  const needle = query.trim().toLowerCase();
  const scoped =
    links?.filter((link) => (scope === "team") === Boolean(link.org)) ?? [];
  const visible = scoped
    .filter((link) =>
      [link.slug, link.url, link.description, link.org?.name].some((value) =>
        value?.toLowerCase().includes(needle),
      ),
    )
    .sort((a, b) => {
      const byMetric =
        sort === "hits"
          ? b.hits - a.hits
          : sort === "recent"
            ? (b.lastUsedAt ? Date.parse(b.lastUsedAt) : 0) -
              (a.lastUsedAt ? Date.parse(a.lastUsedAt) : 0)
            : 0;
      return (
        byMetric ||
        slugOrder.compare(a.slug, b.slug) ||
        slugOrder.compare(a.org?.name ?? "", b.org?.name ?? "")
      );
    });

  return (
    <section aria-labelledby="links-title">
      <div className="actions">
        <h2 id="links-title">Links</h2>
        <button
          ref={newButton}
          type="button"
          disabled={!links || (scope === "team" && !orgs.length)}
          onClick={() => setEditor({ slug: "" })}
        >
          New link
        </button>
      </div>
      <div className="tabs" role="tablist" aria-label="Link scope">
        {(["personal", "team"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            id={`${tab}-tab`}
            aria-selected={scope === tab}
            aria-controls={`${tab}-links`}
            tabIndex={scope === tab ? 0 : -1}
            ref={(element) => {
              tabRefs.current[tab] = element;
            }}
            onClick={() => setScope(tab)}
            onKeyDown={(event) => {
              if (
                !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
              )
                return;
              event.preventDefault();
              const next =
                event.key === "Home"
                  ? "personal"
                  : event.key === "End"
                    ? "team"
                    : tab === "personal"
                      ? "team"
                      : "personal";
              setScope(next);
              tabRefs.current[next]?.focus();
            }}
          >
            {tab === "personal" ? "Personal" : "Team"}
          </button>
        ))}
      </div>
      {(["personal", "team"] as const).map((tab) => (
        <div
          key={tab}
          id={`${tab}-links`}
          role="tabpanel"
          aria-labelledby={`${tab}-tab`}
          hidden={tab !== scope}
        >
          {tab === scope && (
            <>
              <div className="link-tools">
                <label>
                  Search links
                  <input
                    ref={searchInput}
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </label>
                <label>
                  Sort by
                  <select
                    value={sort}
                    onChange={(event) => setSort(event.target.value as Sort)}
                  >
                    <option value="slug">Shortcut</option>
                    <option value="hits">Most hits</option>
                    <option value="recent">Last used</option>
                  </select>
                </label>
              </div>
              {error && <p role="alert">{error}</p>}
              {!links ? (
                !error && <p role="status">Loading links…</p>
              ) : visible.length ? (
                <table className="link-table">
                  <thead>
                    <tr>
                      <th scope="col">Shortcut</th>
                      <th scope="col" className="hits">
                        Hits
                      </th>
                      <th scope="col">Last used</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((link) => (
                      <tr key={link.id}>
                        <td className="link-details">
                          <a
                            href={`${API_URL}/w/${encodeURIComponent(link.slug)}`}
                          >
                            w/{link.slug}
                          </a>
                          {link.org && (
                            <small className="team-name">{link.org.name}</small>
                          )}
                          <small className="destination" title={link.url}>
                            {link.url}
                          </small>
                          {link.description && (
                            <small
                              className="destination"
                              title={link.description}
                            >
                              {link.description}
                            </small>
                          )}
                        </td>
                        <td className="hits">
                          {numberFormat.format(link.hits)}
                        </td>
                        <td>
                          {link.lastUsedAt ? (
                            <time
                              dateTime={link.lastUsedAt}
                              title={exactDate.format(
                                new Date(link.lastUsedAt),
                              )}
                            >
                              {dateFormat.format(new Date(link.lastUsedAt))}
                            </time>
                          ) : (
                            <span className="muted">Never</span>
                          )}
                        </td>
                        <td>
                          <button
                            className="secondary"
                            type="button"
                            aria-label={`Edit w/${link.slug}${link.org ? ` (${link.org.name})` : ""}`}
                            onClick={() => setEditor({ link })}
                          >
                            Edit
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : needle && scoped.length ? (
                <p role="status">
                  No matching links.{" "}
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setQuery("");
                      searchInput.current?.focus();
                    }}
                  >
                    Clear search
                  </button>
                </p>
              ) : (
                <p>
                  {scope === "team" && !orgs.length
                    ? "Create or join an organization to share links."
                    : "No links yet."}
                </p>
              )}
            </>
          )}
        </div>
      ))}
      {editor && (
        <LinkDialog
          editor={editor}
          scope={scope}
          orgs={orgs}
          onClose={() => setEditor(null)}
          focusFallback={() => {
            if (newButton.current && !newButton.current.disabled)
              newButton.current.focus();
            else tabRefs.current[scope]?.focus();
          }}
          onChange={(changed, deletedId) => {
            setLinks((current) => {
              const remaining = (current ?? []).filter(
                (link) => link.id !== (changed?.id ?? deletedId),
              );
              return changed ? [...remaining, changed] : remaining;
            });
          }}
        />
      )}
    </section>
  );
}

function LinkDialog({
  editor,
  scope,
  orgs,
  onClose,
  onChange,
  focusFallback,
}: {
  editor: Editor;
  scope: Scope;
  orgs: Org[];
  onClose: () => void;
  onChange: (link: Link | null, deletedId?: string) => void;
  focusFallback: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const editing = "link" in editor ? editor.link : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);
  useEffect(() => {
    if (deleting) deleteButton.current?.focus();
  }, [deleting]);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
      dialog.current?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const read = (name: string) => String(fields.get(name) ?? "").trim();
    const body = {
      slug: read("slug"),
      url: read("url"),
      description: read("description") || null,
    };
    void run(async () => {
      const { link } = await (editing
        ? api<{ link: Link }>(`/api/links/${editing.id}`, {
            method: "PATCH",
            body: JSON.stringify(body),
          })
        : api<{ link: Link }>("/api/links", {
            method: "POST",
            body: JSON.stringify({
              ...body,
              description: body.description ?? undefined,
              orgId: read("orgId") || undefined,
            }),
          }));
      onChange(link);
    });
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="link-dialog-title"
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={() => {
        onClose();
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) focusFallback();
        });
      }}
    >
      <h2 id="link-dialog-title">
        {deleting ? "Delete link?" : editing ? "Edit link" : "New link"}
      </h2>
      {editing && deleting ? (
        <>
          <p>w/{editing.slug} will stop redirecting from this namespace.</p>
          <div className="dialog-actions">
            <button
              ref={deleteButton}
              className="secondary"
              type="button"
              disabled={busy}
              onClick={() => {
                setDeleting(false);
                setError("");
              }}
            >
              Back
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api(`/api/links/${editing.id}`, { method: "DELETE" });
                  onChange(null, editing.id);
                })
              }
            >
              Delete link
            </button>
          </div>
        </>
      ) : (
        <form onSubmit={save}>
          <label>
            Shortcut
            <input
              name="slug"
              required
              defaultValue={"link" in editor ? editor.link.slug : editor.slug}
              spellCheck={false}
            />
          </label>
          <label>
            Destination
            <input
              name="url"
              type="url"
              required
              defaultValue={"link" in editor ? editor.link.url : editor.url}
            />
          </label>
          <label>
            Description
            <input
              name="description"
              maxLength={MAX_DESCRIPTION_LENGTH}
              defaultValue={editing?.description ?? ""}
            />
          </label>
          {!editing && scope === "team" && (
            <label>
              Organization
              <select name="orgId" required>
                {orgs.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="dialog-actions">
            {editing && (
              <button
                className="secondary delete-action"
                type="button"
                disabled={busy}
                onClick={() => {
                  setDeleting(true);
                  setError("");
                }}
              >
                Delete
              </button>
            )}
            <button
              className="secondary"
              type="button"
              disabled={busy}
              onClick={() => dialog.current?.close()}
            >
              Cancel
            </button>
            <button type="submit" disabled={busy}>
              {editing ? "Save link" : "Create link"}
            </button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </dialog>
  );
}
