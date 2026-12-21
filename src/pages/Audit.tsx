import { useEffect, useState } from "react";
import { api, day, time } from "../lib/api";

type Entry = { id: number; action: string; target: string; at: string; who: string | null };

// 13. Audit log
export default function Audit() {
  const [list, setList] = useState<Entry[]>([]);
  const [err, setErr] = useState("");
  const notAllowed = (e: unknown) => setErr(e instanceof Error ? e.message : "Something went wrong");
  useEffect(() => {
    api<Entry[]>("/api/audit").then(setList).catch(notAllowed);
  }, []);
  // a role the route refuses (403) sees why, not a blank page; other errors show their message too
  if (err) return (
    <div>
      <h1>Audit log</h1>
      <p className="error">{err === "Not allowed for your role" ? "This page isn't available for your role." : err}</p>
    </div>
  );
  return (
    <div>
      <h1>Audit log</h1>
      <table>
        <tbody>
          {list.map((a) => (
            <tr key={a.id}>
              <td>
                {day(a.at)} {time(a.at)}
              </td>
              <td>{a.who || "system"}</td>
              <td>{a.action}</td>
              <td>{a.target}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
