import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import Layout from "./Layout";
import { getSession } from "./lib/session";
import Audit from "./pages/Audit";
import BookingEditor from "./pages/BookingEditor";
import Calendar from "./pages/Calendar";
import ClientProfile from "./pages/ClientProfile";
import Clients from "./pages/Clients";
import Invoices from "./pages/Invoices";
import Login from "./pages/Login";
import Onboarding from "./pages/Onboarding";
import Reminders from "./pages/Reminders";
import Reports from "./pages/Reports";
import Services from "./pages/Services";
import Settings from "./pages/Settings";
import Signup from "./pages/Signup";
import Staff from "./pages/Staff";
import "./styles.css";

function Home() {
  return <Navigate to={getSession() ? "/calendar" : "/login"} replace />;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/signup" element={<Signup />} />
        <Route path="/login" element={<Login />} />
        <Route path="/onboarding" element={<Onboarding />} />
        <Route element={<Layout />}>
          <Route path="/calendar" element={<Calendar />} />
          <Route path="/bookings/new" element={<BookingEditor />} />
          <Route path="/bookings/:id" element={<BookingEditor />} />
          <Route path="/clients" element={<Clients />} />
          <Route path="/clients/:id" element={<ClientProfile />} />
          <Route path="/services" element={<Services />} />
          <Route path="/staff" element={<Staff />} />
          <Route path="/invoices" element={<Invoices />} />
          <Route path="/invoices/:id" element={<Invoices />} />
          <Route path="/reminders" element={<Reminders />} />
          <Route path="/reports" element={<Reports />} />
          <Route path="/audit" element={<Audit />} />
          <Route path="/settings" element={<Settings />} />
        </Route>
        <Route path="*" element={<Home />} />
      </Routes>
    </BrowserRouter>
  </React.StrictMode>,
);
