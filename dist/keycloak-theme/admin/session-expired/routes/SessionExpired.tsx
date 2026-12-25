import { lazy } from "react";
import type { Path } from "react-router-dom";
import type { AppRouteObject } from "../../routes";

export type SessionExpiredParams = { returnToUrl: string; language: string };

const SessionExpiredSection = lazy(() => import("../SessionExpiredSection"));

export const SessionExpiredRoute: AppRouteObject = {
    path: "/session-expired",
    element: <SessionExpiredSection />,
    handle: {
        access: "anyone"
    }
};

export const toSessionExpired = (params: SessionExpiredParams): Partial<Path> => ({
    pathname: SessionExpiredRoute.path,
    search: new URLSearchParams(params).toString()
});
