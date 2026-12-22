import {
  ActionMessage,
  Button,
  Dialog,
  EmptyState,
  Field,
  FilterBar,
  Input,
  ListPage,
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
import { isPresent, type Link, linkSchema } from "@warp/shared";
import { MAX_DESCRIPTION_LENGTH } from "@warp/shared/constants";
import { type SubmitEvent, useEffect, useRef, useState } from "react";
import { z } from "zod";

import { api, API_URL, send } from "./lib/api";

const linksSchema = z.object({ links: z.array(linkSchema) });
const linkResponseSchema = z.object({ link: linkSchema });

type Org = { id: string; name: string };
const scopeSchema = z.enum(["personal", "team"]);
const sortSchema = z.enum(["slug", "hits", "recent"]);
type Scope = z.infer<typeof scopeSchema>;
type Sort = z.infer<typeof sortSchema>;
type Editor = { link: Link } | { slug: string; url?: string };
const slugOrder = new Intl.Collator(undefined, { numeric: true });
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const exactDate = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const numberFormat = new Intl.NumberFormat();

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Request failed";
}

function formText(fields: FormData, name: string): string {
  const value = fields.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function newLinkEditor(slug: string | null, url: string | null): Editor {
  return url === null ? { slug: slug ?? "" } : { slug: slug ?? "", url };
}

function lastUsed(link: Link): number {
  return isPresent(link.lastUsedAt) ? Date.parse(link.lastUsedAt) : 0;
}

function sortMetric(sort: Sort, a: Link, b: Link): number {
  if (sort === "hits") return b.hits - a.hits;
  if (sort === "recent") return lastUsed(b) - lastUsed(a);
  return 0;
}

function listStatus(state: {
  loaded: boolean;
  hasError: boolean;
  visibleCount: number;
  filtered: boolean;
}) {
  if (!state.loaded) return state.hasError ? "error" : "loading";
  if (state.visibleCount > 0) return "ready";
  return state.filtered ? "no-results" : "empty";
}

function dialogTitle(deleting: boolean, editing: boolean): string {
  if (deleting) return "Delete link?";
  return editing ? "Edit link" : "New link";
}

function LinkResults({
  links,
  scope,
  onEdit,
}: {
  links: Link[];
  scope: Scope;
  onEdit: (link: Link, control: HTMLElement) => void;
}) {
  return (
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
        {links.map((link) => (
          <TableRow key={link.id}>
            <TableCell className="whitespace-normal">
              <a
                className="block truncate font-medium text-foreground underline underline-offset-4 hover:text-muted-foreground"
                title={`w/${link.slug}`}
                href={`${API_URL}/w/${encodeURIComponent(link.slug)}`}
              >
                w/{link.slug}
              </a>
              {link.org && (
                <span
                  className="block truncate text-ui text-muted-foreground"
                  title={link.org.name}
                >
                  {link.org.name}
                </span>
              )}
              <span
                className="block truncate text-ui text-muted-foreground"
                title={link.url}
              >
                {link.url}
              </span>
              {isPresent(link.description) && (
                <span
                  className="block truncate text-ui text-muted-foreground"
                  title={link.description}
                >
                  {link.description}
                </span>
              )}
            </TableCell>
            <TableCell numeric>{numberFormat.format(link.hits)}</TableCell>
            <TableCell className="whitespace-normal text-ui text-muted-foreground">
              {isPresent(link.lastUsedAt) ? (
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
                onClick={(event) => {
                  onEdit(link, event.currentTarget);
                }}
              >
                Edit
              </Button>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function readRequest() {
  const params = new URLSearchParams(location.search);
  return {
    edit: params.get("edit"),
    slug: params.get("slug"),
    url: params.get("url"),
    create: location.pathname === "/new" || params.has("slug"),
  };
}

export function LinkList({ orgs }: { orgs: Org[] }) {
  const [links, setLinks] = useState<Link[] | null>(null);
  const [error, setError] = useState("");
  const [scope, setScope] = useState<Scope>("personal");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("slug");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [request] = useState(readRequest);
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
    api("/api/links", linksSchema)
      .then(({ links: loaded }) => {
        if (!active) return;
        setLinks(loaded);
        if (isPresent(request.edit)) {
          const link =
            loaded.find((item) => item.id === request.edit) ??
            loaded.find((item) => item.slug === request.edit);
          if (!link) setError("That link could not be found.");
          else {
            setScope(link.org ? "team" : "personal");
            setEditor({ link });
          }
        } else if (request.create)
          setEditor(newLinkEditor(request.slug, request.url));
        if (request.create || isPresent(request.edit)) {
          const url = new URL(location.href);
          url.pathname = "/";
          url.searchParams.delete("edit");
          url.searchParams.delete("slug");
          url.searchParams.delete("url");
          history.replaceState(history.state, "", url);
        }
      })
      .catch((err: unknown) => {
        if (active) setError(errorMessage(err));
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
      [link.slug, link.url, link.description, link.org?.name].some(
        (value) => value?.toLowerCase().includes(needle) === true,
      ),
    )
    .toSorted((a, b) => {
      return (
        sortMetric(sort, a, b) ||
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
      <ListPage
        title="Links"
        actions={
          <Button
            ref={newButton}
            type="button"
            disabled={!links || (scope === "team" && !orgs.length)}
            onClick={(event) => {
              openEditor({ slug: "" }, event.currentTarget);
            }}
          >
            New link
          </Button>
        }
        tabs={
          <Tabs
            value={scope}
            onValueChange={(value) => {
              setScope(scopeSchema.parse(value));
            }}
          >
            <TabsList aria-label="Link scope">
              <TabsTrigger
                ref={scope === "personal" ? activeTab : undefined}
                value="personal"
              >
                Personal
              </TabsTrigger>
              <TabsTrigger
                ref={scope === "team" ? activeTab : undefined}
                value="team"
              >
                Team
              </TabsTrigger>
            </TabsList>
          </Tabs>
        }
        status={listStatus({
          loaded: links !== null,
          hasError: error !== "",
          visibleCount: visible.length,
          filtered: needle !== "" && scoped.length > 0,
        })}
        error={error}
        onClearFilters={clearSearch}
        emptyState={
          <EmptyState
            title={
              scope === "team" && !orgs.length
                ? "Create or join an organization to share links."
                : "No links yet."
            }
          />
        }
        filters={
          <FilterBar
            ref={searchBar}
            search={{
              "aria-label": "Search links",
              placeholder: "Search links",
              value: query,
              onChange: (event) => {
                setQuery(event.target.value);
              },
            }}
          >
            <div className="flex items-center gap-2">
              <label
                htmlFor="link-sort"
                className="shrink-0 text-ui text-muted-foreground"
              >
                Sort by
              </label>
              <Select
                id="link-sort"
                value={sort}
                onChange={(event) => {
                  setSort(sortSchema.parse(event.target.value));
                }}
              >
                <option value="slug">Shortcut</option>
                <option value="hits">Most hits</option>
                <option value="recent">Last used</option>
              </Select>
            </div>
          </FilterBar>
        }
      >
        {links && visible.length > 0 && (
          <LinkResults
            links={visible}
            scope={scope}
            onEdit={(link, control) => {
              openEditor({ link }, control);
            }}
          />
        )}
      </ListPage>
      {editor && (
        <LinkEditor
          editor={editor}
          scope={scope}
          orgs={orgs}
          onClose={() => {
            setEditor(null);
          }}
          restoreFocus={() => {
            if (openingControl.current?.isConnected === true)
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

  async function execute(task: () => Promise<void>) {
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
  function run(task: () => Promise<void>) {
    execute(task).catch(console.error);
  }
  function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const read = (name: string) => formText(fields, name);
    const body = {
      slug: read("slug"),
      url: read("url"),
      description: read("description") || null,
    };
    run(async () => {
      const { link } = await (editing
        ? api(`/api/links/${editing.id}`, linkResponseSchema, {
            method: "PATCH",
            body: JSON.stringify(body),
          })
        : api("/api/links", linkResponseSchema, {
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
      title={dialogTitle(deleting, editing !== null)}
      dismissible={!busy}
      onClose={onClose}
      contentProps={{
        className: "[&>[data-slot=dialog-close]]:hidden",
        "aria-describedby": deleting ? "delete-link-description" : undefined,
        onEscapeKeyDown: (event) => {
          if (busy) event.preventDefault();
        },
        onPointerDownOutside: (event) => {
          event.preventDefault();
        },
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
              onClick={() => {
                run(async () => {
                  await send(`/api/links/${editing.id}`, { method: "DELETE" });
                  onChange(null, editing.id);
                });
              }}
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
      {error && <ActionMessage tone="error">{error}</ActionMessage>}
    </Dialog>
  );
}
