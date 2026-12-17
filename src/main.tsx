import { StrictMode } from "react";
import ReactDOM from "react-dom/client";
import { createHashRouter, RouterProvider } from "react-router-dom";

import store from "./store";
import { Provider } from "react-redux";

import { I18nProvider } from "@lingui/react";
import {
  dynamicActivate,
  i18n,
  syncNativeMenuLocale,
} from "./i18n";
import DefaultLayout from "./layouts/default";
import About from "./pages/about";
import Translator from "./pages/translator";
import { parseStoredLocale } from "./utils/locale";
import { initializeDesktop } from "@/lib/desktop";
import "./index.css";
const router = createHashRouter([
  {
    path: "/",
    element: <DefaultLayout />,
    children: [
      {
        path: "/",
        element: <Translator />,
      },
      {
        path: "/settings",
        element: <Translator />,
      },
    ],
  },
  {
    path: "/about",
    element: <About />,
  },
]);

async function bootstrap() {
  await initializeDesktop();
  const initialLocale = parseStoredLocale(localStorage.getItem("language"));
  const activatedLocale = await dynamicActivate(initialLocale);
  syncNativeMenuLocale(activatedLocale);

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <StrictMode>
      <I18nProvider i18n={i18n}>
        <Provider store={store}>
          <RouterProvider router={router} />
        </Provider>
      </I18nProvider>
    </StrictMode>
  );
}

void bootstrap();
