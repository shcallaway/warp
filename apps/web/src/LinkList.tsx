import {
  ActionMessage,
  Button,
  DetailSheet,
  Field,
  FormActions,
  Input,
  ListPage,
  type ResourceListItem,
  Select,
  Stack,
} from "@shcallaway/gui";
import { isPresent, type Link, linkSchema } from "@warp/shared";
import { MAX_DESCRIPTION_LENGTH } from "@warp/shared/constants";
import { type SubmitEvent, useCallback, useEffect, useState } from "react";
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
const numberFormat = new Intl.NumberFormat();

const PAGE_SIZE = 50;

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

function toItem(
  link: Link,
  onEdit: (link: Link) => void,
  onDelete: (link: Link) => void,
): ResourceListItem {
  return {
    id: link.id,
    title: `w/${link.slug}`,
    description: link.url,
    meta: [link.org?.name, numberFormat.format(link.hits) + " hits"].filter(
      isPresent,
    ),
    timestamps: isPresent(link.lastUsedAt)
      ? [{ label: "Last used", at: link.lastUsedAt }]
      : [],
    onOpen: () => {
      onEdit(link);
    },
    action: {
      label: "Open",
      href: `${API_URL}/w/${encodeURIComponent(link.slug)}`,
    },
    menu: [
      {
        label: "Delete",
        onSelect: () => {
          onDelete(link);
        },
        confirm: {
          title: `Delete w/${link.slug}?`,
          description: `w/${link.slug} will stop redirecting.`,
          confirmLabel: "Delete link",
        },
      },
    ],
  };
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
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [request] = useState(readRequest);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    api("/api/links", linksSchema)
      .then(({ links: loaded }) => {
        if (!active) return;
        setError("");
        setLinks(loaded);
        if (attempt > 0) return;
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
  }, [request, attempt]);

  const remove = useCallback((link: Link) => {
    send(`/api/links/${link.id}`, { method: "DELETE" })
      .then(() => {
        setLinks((current) => (current ?? []).filter((l) => l.id !== link.id));
      })
      .catch((err: unknown) => {
        setError(errorMessage(err));
      });
  }, []);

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
  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const shown = visible.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  return (
    <>
      <ListPage
        title="Links"
        action={
          <Button
            type="button"
            disabled={!links || (scope === "team" && !orgs.length)}
            onClick={() => {
              setEditor({ slug: "" });
            }}
          >
            New link
          </Button>
        }
        tabs={{
          items: [
            { value: "personal", label: "Personal" },
            { value: "team", label: "Team" },
          ],
          value: scope,
          onValueChange: (value) => {
            setScope(scopeSchema.parse(value));
            setPage(1);
          },
        }}
        search={{
          value: query,
          placeholder: "Search links",
          onChange: (value) => {
            setQuery(value);
            setPage(1);
          },
        }}
        filters={[
          {
            label: "Sort by",
            value: sort,
            onChange: (value) => {
              setSort(sortSchema.parse(value));
            },
            options: [
              { value: "slug", label: "Shortcut" },
              { value: "hits", label: "Most hits" },
              { value: "recent", label: "Last used" },
            ],
          },
        ]}
        status={listStatus({
          loaded: links !== null,
          hasError: error !== "",
          visibleCount: visible.length,
          filtered: needle !== "" && scoped.length > 0,
        })}
        {...(error === "" ? {} : { error })}
        onRetry={() => {
          setError("");
          setAttempt((n) => n + 1);
        }}
        onClearFilters={() => {
          setQuery("");
        }}
        empty={{
          title:
            scope === "team" && !orgs.length
              ? "Create or join an organization to share links."
              : "No links yet.",
        }}
        items={shown.map((link) =>
          toItem(
            link,
            (target) => {
              setEditor({ link: target });
            },
            remove,
          ),
        )}
        aria-label={scope === "team" ? "Team links" : "Personal links"}
        {...(pageCount > 1
          ? {
              pagination: {
                page: current,
                pageCount,
                total: visible.length,
                pageSize: PAGE_SIZE,
                onPageChange: setPage,
              },
            }
          : {})}
      />
      {editor && (
        <LinkEditor
          editor={editor}
          scope={scope}
          orgs={orgs}
          onClose={() => {
            setEditor(null);
          }}
          onChange={(changed) => {
            setLinks((existing) => [
              ...(existing ?? []).filter((link) => link.id !== changed.id),
              changed,
            ]);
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
}: {
  editor: Editor;
  scope: Scope;
  orgs: Org[];
  onClose: () => void;
  onChange: (link: Link) => void;
}) {
  const editing = "link" in editor ? editor.link : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function execute(task: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await task();
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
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
    execute(async () => {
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
    }).catch(console.error);
  }
  return (
    <DetailSheet
      open
      title={editing ? "Edit link" : "New link"}
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <FormActions
          form="link-form"
          submitLabel={editing ? "Save link" : "Create link"}
          submitting={busy}
          onCancel={onClose}
        />
      }
    >
      <form id="link-form" onSubmit={save}>
        <Stack>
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
          <Field label="Description (optional)">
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
          {error && <ActionMessage tone="error">{error}</ActionMessage>}
        </Stack>
      </form>
    </DetailSheet>
  );
}
