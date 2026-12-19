import "@eve-chat/workbook/polyfill"; // first: randomUUID over http on a network address
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Account } from "./components/Account";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Account>
      <App />
    </Account>
  </StrictMode>,
);
