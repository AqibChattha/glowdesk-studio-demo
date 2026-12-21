import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { getSession, setSession, type Role } from "./lib/session";
import { api } from "./lib/api";

const NAV: { to: string; label: string; roles: Role[] }[] = [
  { to: "/calendar", label: "Calendar", roles: ["owner", "staff", "front_desk"] },
  { to: "/clients", label: "Clients", roles: ["owner", "staff", "front_desk"] },
  { to: "/services", label: "Services", roles: ["owner"] },
  { to: "/staff", label: "Staff & shifts", roles: ["owner"] },
  { to: "/invoices", label: "Invoices", roles: ["owner", "front_desk"] },
  { to: "/reminders", label: "Reminders", roles: ["owner", "front_desk"] },
  { to: "/reports", label: "Reports", roles: ["owner"] },
  { to: "/audit", label: "Audit log", roles: ["owner"] },
  { to: "/settings", label: "Settings", roles: ["owner", "staff", "front_desk"] },
];

export default function Layout() {
  const s = getSession();
  const nav = useNavigate();
  const role = s?.user.role || "owner";
  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">
          Glow<span>desk</span>
        </div>
        <div className="studio">{s?.studioName}</div>
        <nav>
          {NAV.filter((n) => n.roles.includes(role)).map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? "nav on" : "nav")}>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <button
          className="link"
          onClick={async () => {
            await api("/api/auth/logout", { method: "POST", body: {} }).catch(() => {});
            setSession(null);
            nav("/login");
          }}
        >
          Log out
        </button>
      </aside>
      <main className="main">
        <Outlet />
        <p className="sample">Sample app · synthetic data · don't enter real data</p>
      </main>
    </div>
  );
}
