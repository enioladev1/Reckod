import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { initEvents } from "./store/app";
import "./index.css";

initEvents();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
