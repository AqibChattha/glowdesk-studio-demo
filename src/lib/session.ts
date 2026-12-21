export type Role = "owner" | "staff" | "front_desk";
export type Session = {
  user: { id: string; name: string; email: string; role: Role };
  studioId: string;
  studioName: string;
};

const KEY = "glowdesk_session";

export function getSession(): Session | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) || "null");
  } catch {
    return null;
  }
}

export function setSession(s: Session | null) {
  if (s) localStorage.setItem(KEY, JSON.stringify(s));
  else localStorage.removeItem(KEY);
}
