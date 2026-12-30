/** Shared notify_staff input rules. The SQL function is the source of truth. */

export const NOTIFY_STAFF_TITLE_MAX = 200;
export const NOTIFY_STAFF_BODY_MAX = 2000;
export const NOTIFY_STAFF_HREF_MAX = 300;
export const CLIENT_BRIEF_TITLE = "New client project brief";

const INTERNAL_HREF =
  /^\/[A-Za-z0-9/_\-?=&%.]*$/;
const PROJECT_HREF =
  /^\/projects\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function isInternalNotifyHref(href: string | null | undefined): boolean {
  if (href == null || href === "") return true;
  if (href.length > NOTIFY_STAFF_HREF_MAX) return false;
  if (href.startsWith("//")) return false;
  if (href.includes("://")) return false;
  if (href.includes("..")) return false;
  return INTERNAL_HREF.test(href);
}

export function parseClientBriefProjectId(
  href: string | null | undefined
): string | null {
  if (!href) return null;
  const match = PROJECT_HREF.exec(href);
  return match ? match[1].toLowerCase() : null;
}

export function validateStaffNotifyInput(input: {
  title: string;
  body?: string | null;
  href?: string | null;
}): { ok: true } | { ok: false; error: string } {
  const title = input.title.trim();
  if (!title) return { ok: false, error: "Title is required" };
  if (title.length > NOTIFY_STAFF_TITLE_MAX) {
    return { ok: false, error: "Title is too long" };
  }
  if ((input.body ?? "").length > NOTIFY_STAFF_BODY_MAX) {
    return { ok: false, error: "Body is too long" };
  }
  if (!isInternalNotifyHref(input.href ?? null)) {
    return { ok: false, error: "Href must be an internal path" };
  }
  return { ok: true };
}

export function validateClientBriefNotifyInput(input: {
  projectId: string;
}): { ok: true; href: string } | { ok: false; error: string } {
  const href = `/projects/${input.projectId}`;
  if (!parseClientBriefProjectId(href)) {
    return { ok: false, error: "Project id must be a UUID" };
  }
  return { ok: true, href };
}
