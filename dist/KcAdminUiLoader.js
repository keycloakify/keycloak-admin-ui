import { jsx as _jsx } from "react/jsx-runtime";
import { Suspense, useMemo } from "react";
import { assert, is } from "tsafe/assert";
import { patchFetchForOlderKeycloak } from "./patchFetchForOlderKeycloak";
let kcContext_global = undefined;
export function createGetKcContext() {
    function getKcContext() {
        if (kcContext_global === undefined) {
            throw new Error("getKcContext can only be called once KcAdminUi has been loaded");
        }
        assert;
        assert(is(kcContext_global));
        return { kcContext: kcContext_global };
    }
    return { getKcContext };
}
export function KcAdminUiLoader(props) {
    const { kcContext, KcAdminUi, loadingFallback } = props;
    assert(is(KcAdminUi));
    useMemo(() => {
        try {
            init({
                kcContext
            });
        }
        catch (error) {
            // NOTE: The error can be "swallowed" by React
            setTimeout(() => {
                throw error;
            }, 0);
        }
    }, []);
    return (_jsx(Suspense, { fallback: loadingFallback, children: (() => {
            const node = _jsx(KcAdminUi, {});
            if (node === null) {
                return loadingFallback;
            }
            return node;
        })() }));
}
let previousRunParamsFingerprint = undefined;
function init(params) {
    exit_condition: {
        const paramsFingerprint = JSON.stringify(params);
        if (previousRunParamsFingerprint === undefined) {
            previousRunParamsFingerprint = paramsFingerprint;
            break exit_condition;
        }
        if (paramsFingerprint !== previousRunParamsFingerprint) {
            window.location.reload();
            return;
        }
        return;
    }
    const { kcContext } = params;
    kcContext_global = kcContext;
    const environment = {
        serverBaseUrl: kcContext.serverBaseUrl,
        adminBaseUrl: kcContext.adminBaseUrl,
        authUrl: kcContext.authUrl,
        authServerUrl: kcContext.authServerUrl,
        realm: kcContext.loginRealm,
        clientId: kcContext.clientId,
        resourceUrl: kcContext.resourceUrl,
        logo: "",
        logoUrl: "",
        darkMode: kcContext.darkMode,
        consoleBaseUrl: kcContext.consoleBaseUrl,
        masterRealm: kcContext.masterRealm,
        resourceVersion: kcContext.resourceVersion
    };
    {
        const undefinedKeys = Object.entries(environment)
            .filter(([, value]) => value === undefined)
            .map(([key]) => key);
        if (undefinedKeys.length > 0) {
            console.error("Need KcContext polyfill for ", undefinedKeys.join(", "));
        }
    }
    {
        assert();
        const script = document.createElement("script");
        script.id = "environment";
        script.type = "application/json";
        script.textContent = JSON.stringify(environment, null, 1);
        document.body.appendChild(script);
    }
    patchFetchForOlderKeycloak({
        isKeycloak26_7OrNewer: kcContext.themeResources !== undefined
    });
    inject_kc_context_properties_styles_if_any: {
        const { styles } = kcContext.properties;
        if (!styles) {
            break inject_kc_context_properties_styles_if_any;
        }
        const relativeUrls = styles.split(" ").map(s => s.trim());
        if (relativeUrls.length === 0) {
            break inject_kc_context_properties_styles_if_any;
        }
        const { appendLinksToHead, removeLinksFromHead } = (() => {
            const CUSTOM_ATTRIBUTE_NAME = "data-properties-styles";
            const links = relativeUrls.map(relativeUrl => {
                const url = `${kcContext.serverBaseUrl}${kcContext.resourceUrl}/${relativeUrl}`;
                const link = document.createElement("link");
                link.rel = "stylesheet";
                link.href = url;
                link.setAttribute(CUSTOM_ATTRIBUTE_NAME, "true");
                return link;
            });
            function appendLinksToHead() {
                links.forEach(link => {
                    document.head.appendChild(link);
                });
            }
            function removeLinksFromHead() {
                document.querySelectorAll(`link[${CUSTOM_ATTRIBUTE_NAME}="true"]`).forEach(link => {
                    link.remove();
                });
            }
            return { appendLinksToHead, removeLinksFromHead };
        })();
        appendLinksToHead();
        (function callee() {
            const observer = new MutationObserver(mutations => {
                const hasAddedNodes = (() => {
                    for (const mutation of mutations) {
                        if (mutation.addedNodes.length !== 0) {
                            return true;
                        }
                    }
                    return false;
                })();
                if (!hasAddedNodes) {
                    return;
                }
                observer.disconnect();
                removeLinksFromHead();
                appendLinksToHead();
                callee();
            });
            observer.observe(document.head, {
                childList: true,
                subtree: false
            });
        })();
    }
}
//# sourceMappingURL=KcAdminUiLoader.js.map