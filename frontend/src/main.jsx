import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./styles.css";
import "./hub.css"; // visual no padrão do New Products Hub (precisa vir depois do styles.css)
createRoot(document.getElementById("root")).render(<React.StrictMode><App /></React.StrictMode>);
