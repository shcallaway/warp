import {
  Button,
  Dialog,
  EmptyState,
  EntityListPage,
  Field,
  FilterBar,
  Input,
  LoadingState,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@shcallaway/gui";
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

export function LinkList({
  orgs,
  children,
}: {
  orgs: Org[];
  children: React.ReactNode;
}) {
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
  const newButton = useRef<HTMLButtonElement>(null);
  const searchBar = useRef<HTMLDivElement>(null);
  const activeTab = useRef<HTMLButtonElement>(null);
  const openingControl = useRef<HTMLElement | null>(null);

  function openEditor(next: Editor, control: HTMLElement) {
    openingControl.current = control;
    setEditor(next);
  }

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

  function clearSearch() {
    setQuery("");
    searchBar.current?.querySelector("input")?.focus();
  }

  return (
    <>
      <EntityListPage
        layout="default"
        title="Links"
        actions={
          <Button
            ref={newButton}
            type="button"
            disabled={!links || (scope === "team" && !orgs.length)}
            onClick={(event) => openEditor({ slug: "" }, event.currentTarget)}
          >
            New link
          </Button>
        }
        tabs={
          <Tabs
            value={scope}
            onValueChange={(value) => setScope(value as Scope)}
          >
            <TabsList aria-label="Link scope">
              <TabsTrigger
                ref={scope === "personal" ? activeTab : undefined}
                value="personal"
                id="personal-tab"
                aria-controls="link-results"
              >
                Personal
              </TabsTrigger>
              <TabsTrigger
                ref={scope === "team" ? activeTab : undefined}
                value="team"
                id="team-tab"
                aria-controls="link-results"
              >
                Team
              </TabsTrigger>
            </TabsList>
          </Tabs>
        }
      >
        <div
          id="link-results"
          role="tabpanel"
          aria-labelledby={`${scope}-tab`}
          className="grid gap-4"
        >
          <FilterBar
            ref={searchBar}
            search={{
              "aria-label": "Search links",
              placeholder: "Search links",
              value: query,
              onChange: (event) => setQuery(event.target.value),
            }}
          >
            <div className="flex items-center gap-2">
              <label
                htmlFor="link-sort"
                className="shrink-0 text-ui text-text-muted"
              >
                Sort by
              </label>
              <Select
                id="link-sort"
                value={sort}
                onChange={(event) => setSort(event.target.value as Sort)}
              >
                <option value="slug">Shortcut</option>
                <option value="hits">Most hits</option>
                <option value="recent">Last used</option>
              </Select>
            </div>
          </FilterBar>
          {error && (
            <p role="alert" className="text-status-danger">
              {error}
            </p>
          )}
          {!links ? (
            !error && <LoadingState />
          ) : !visible.length ? (
            needle && scoped.length ? (
              <EmptyState
                title="No matching links."
                actions={
                  <Button variant="outline" type="button" onClick={clearSearch}>
                    Clear search
                  </Button>
                }
              />
            ) : (
              <EmptyState
                title={
                  scope === "team" && !orgs.length
                    ? "Create or join an organization to share links."
                    : "No links yet."
                }
              />
            )
          ) : (
            <Table
              className="table-fixed"
              aria-label={scope === "team" ? "Team links" : "Personal links"}
            >
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Shortcut</TableHead>
                  <TableHead scope="col" numeric className="w-14 sm:w-20">
                    Hits
                  </TableHead>
                  <TableHead scope="col" className="w-24 sm:w-36">
                    Last used
                  </TableHead>
                  <TableHead scope="col" className="w-16 text-right">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((link) => (
                  <TableRow key={link.id}>
                    <TableCell className="whitespace-normal">
                      <a
                        className="block truncate font-medium text-text-default underline underline-offset-4 hover:text-text-muted"
                        title={`w/${link.slug}`}
                        href={`${API_URL}/w/${encodeURIComponent(link.slug)}`}
                      >
                        w/{link.slug}
                      </a>
                      {link.org && (
                        <span
                          className="block truncate text-ui text-text-muted"
                          title={link.org.name}
                        >
                          {link.org.name}
                        </span>
                      )}
                      <span
                        className="block truncate text-ui text-text-muted"
                        title={link.url}
                      >
                        {link.url}
                      </span>
                      {link.description && (
                        <span
                          className="block truncate text-ui text-text-muted"
                          title={link.description}
                        >
                          {link.description}
                        </span>
                      )}
                    </TableCell>
                    <TableCell numeric>
                      {numberFormat.format(link.hits)}
                    </TableCell>
                    <TableCell className="whitespace-normal text-ui text-text-muted">
                      {link.lastUsedAt ? (
                        <time
                          dateTime={link.lastUsedAt}
                          title={exactDate.format(new Date(link.lastUsedAt))}
                        >
                          {dateFormat.format(new Date(link.lastUsedAt))}
                        </time>
                      ) : (
                        "Never"
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        aria-label={`Edit w/${link.slug}${link.org ? ` (${link.org.name})` : ""}`}
                        onClick={(event) =>
                          openEditor({ link }, event.currentTarget)
                        }
                      >
                        Edit
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </div>
        {children}
      </EntityListPage>
      {editor && (
        <LinkEditor
          editor={editor}
          scope={scope}
          orgs={orgs}
          onClose={() => setEditor(null)}
          restoreFocus={() => {
            if (openingControl.current?.isConnected)
              openingControl.current.focus();
            else if (newButton.current && !newButton.current.disabled)
              newButton.current.focus();
            else activeTab.current?.focus();
            openingControl.current = null;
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
    </>
  );
}

function LinkEditor({
  editor,
  scope,
  orgs,
  onClose,
  onChange,
  restoreFocus,
}: {
  editor: Editor;
  scope: Scope;
  orgs: Org[];
  onClose: () => void;
  onChange: (link: Link | null, deletedId?: string) => void;
  restoreFocus: () => void;
}) {
  const editing = "link" in editor ? editor.link : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (deleting) deleteButton.current?.focus();
  }, [deleting]);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
      onClose();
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
    <Dialog
      open
      title={deleting ? "Delete link?" : editing ? "Edit link" : "New link"}
      dismissible={!busy}
      onClose={onClose}
      contentProps={{
        className: "[&>[data-slot=dialog-close]]:hidden",
        "aria-describedby": deleting ? "delete-link-description" : undefined,
        onEscapeKeyDown: (event) => {
          if (busy) event.preventDefault();
        },
        onPointerDownOutside: (event) => event.preventDefault(),
        onCloseAutoFocus: (event) => {
          event.preventDefault();
          restoreFocus();
        },
      }}
    >
      {editing && deleting ? (
        <>
          <p id="delete-link-description">
            w/{editing.slug} will stop redirecting from this namespace.
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              ref={deleteButton}
              variant="ghost"
              type="button"
              disabled={busy}
              onClick={() => {
                setDeleting(false);
                setError("");
              }}
            >
              Back
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api(`/api/links/${editing.id}`, { method: "DELETE" });
                  onChange(null, editing.id);
                })
              }
            >
              Delete link
            </Button>
          </div>
        </>
      ) : (
        <form onSubmit={save} className="grid gap-3">
          <Field label="Shortcut">
            <Input
              name="slug"
              required
              defaultValue={"link" in editor ? editor.link.slug : editor.slug}
              spellCheck={false}
            />
          </Field>
          <Field label="Destination">
            <Input
              name="url"
              type="url"
              required
              defaultValue={"link" in editor ? editor.link.url : editor.url}
            />
          </Field>
          <Field label="Description">
            <Input
              name="description"
              maxLength={MAX_DESCRIPTION_LENGTH}
              defaultValue={editing?.description ?? ""}
            />
          </Field>
          {!editing && scope === "team" && (
            <Field label="Organization">
              <Select name="orgId" required>
                {orgs.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {editing && (
              <Button
                className="mr-auto"
                variant="ghost"
                type="button"
                disabled={busy}
                onClick={() => {
                  setDeleting(true);
                  setError("");
                }}
              >
                Delete
              </Button>
            )}
            <Button
              variant="ghost"
              type="button"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {editing ? "Save link" : "Create link"}
            </Button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="text-status-danger">
          {error}
        </p>
      )}
    </Dialog>
  );
}
