/**
 * Lets this version of the Admin UI, made for Keycloak 26.8, run on Keycloak 26.5, 26.6 and 26.7.
 * The goal is that nobody is prevented from updating Keycloak, or their theme, by the other one.
 *
 * The request of the UI is always sent first, as is. We only step in when the server answers that
 * it doesn't know the endpoint, or a field. As a result, this does nothing on Keycloak 26.8.
 *
 * When syncing with a new Keycloak version: list the endpoints and the fields that the UI started
 * to use, add them here, and remove what only concerns the versions that are no longer supported.
 */
export function patchFetchForOlderKeycloak(params) {
    const { isKeycloak26_7OrNewer } = params;
    // NOTE: DPoP is already in place at this point, it signs the requests made with realFetch.
    const realFetch = window.fetch;
    let lastWrite = undefined;
    const patchedFetch = async (input, init) => {
        var _a;
        if (input instanceof Request) {
            return realFetch(input, init);
        }
        const url = new URL(input, window.location.href);
        const method = ((_a = init === null || init === void 0 ? void 0 : init.method) !== null && _a !== void 0 ? _a : "GET").toUpperCase();
        if (!isKeycloak26_7OrNewer && /\/admin\/[^/]+\/console\/whoami$/.test(url.pathname)) {
            return addRolesIntroducedIn26_7(await realFetch(input, init));
        }
        const match = url.pathname.match(/^(.*\/admin\/realms\/[^/]+)(?:\/(.+?))?\/?$/);
        if (match === null) {
            return realFetch(input, init);
        }
        const [, realmPath, path = ""] = match;
        const previousWrite = lastWrite;
        if (method !== "GET") {
            lastWrite = `${method} ${path}`;
        }
        const response = await realFetch(input, init);
        if (method === "GET" && /^ui-ext\/authentication-management\/(clients|idp)\//.test(path)) {
            return addIdsToUsedBy(response);
        }
        if (method === "GET" &&
            /^(organizations\/[^/]+\/identity-providers|identity-provider\/instances)(\/[^/]+)?$/.test(path)) {
            return addOrganizationLinks(response);
        }
        if (response.status === 400 && typeof (init === null || init === void 0 ? void 0 : init.body) === "string") {
            return retryWithoutUnknownFields({ response, input, init, body: init.body });
        }
        if (!(await isUnknownEndpoint(response))) {
            return response;
        }
        const fallback = getFallback({
            method,
            path,
            searchParams: url.searchParams,
            body: init === null || init === void 0 ? void 0 : init.body,
            previousWrite,
            call: async (path, method = "GET", body) => {
                const headers = new Headers(init === null || init === void 0 ? void 0 : init.headers);
                headers.set("Content-Type", "application/json");
                const response = await realFetch(`${url.origin}${realmPath}/${path}`, {
                    method,
                    headers,
                    body: body === undefined ? undefined : JSON.stringify(body)
                });
                if (!response.ok) {
                    throw response;
                }
                return response.status === 204 ? undefined : response.json();
            }
        });
        if (fallback === undefined) {
            return response;
        }
        try {
            return toJsonResponse(await fallback());
        }
        catch (error) {
            if (error instanceof Response) {
                return error;
            }
            throw error;
        }
    };
    async function retryWithoutUnknownFields(params) {
        var _a;
        const { input, init } = params;
        let { response, body } = params;
        // NOTE: The server reports the unknown fields one at a time.
        while (response.status === 400) {
            const field = (_a = (await response.clone().text()).match(/Unrecognized field \\?"(\w+)/)) === null || _a === void 0 ? void 0 : _a[1];
            if (field === undefined) {
                return response;
            }
            const newBody = removeFieldIfUnused({ body, field });
            if (newBody === undefined) {
                // The admin uses an option that this server doesn't have: let the UI show the error.
                return response;
            }
            body = newBody;
            response = await realFetch(input, { ...init, body });
        }
        return response;
    }
    // NOTE: Can't be done by the browserRuntimeFreeze() of oidc-spa, it would prevent us from patching.
    Object.defineProperty(window, "fetch", {
        configurable: false,
        enumerable: true,
        get: () => patchedFetch,
        set: () => {
            throw new Error("window.fetch is frozen");
        }
    });
}
function toJsonResponse(data) {
    if (data === undefined) {
        return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json" }
    });
}
async function isUnknownEndpoint(response) {
    switch (response.status) {
        case 405:
            return true;
        case 404:
            // NOTE: When it's the user, the client... that doesn't exist the message is a different one.
            return (await response.clone().text()).includes("HTTP 404 Not Found");
        default:
            return false;
    }
}
/** Returns undefined if the field holds a meaningful value, we don't want to silently ignore it. */
function removeFieldIfUnused(params) {
    const { body, field } = params;
    // NOTE: Added by addOrganizationLinks(), the server has it as organizationId.
    const isRedundant = field === "organizationLinks";
    const defaultValues = {
        maxSecondaryAuthFailures: 100,
        mode: "DEFAULT",
        webAuthnPolicyPasswordlessMediation: "conditional"
    };
    let isRemoved = false;
    let isUsed = false;
    const newBody = JSON.stringify(JSON.parse(body), (key, value) => {
        if (key !== field) {
            return value;
        }
        if (isRedundant ||
            value === defaultValues[field] ||
            [false, 0, "", null, "not specified"].includes(value) ||
            (Array.isArray(value) && value.length === 0)) {
            isRemoved = true;
            return undefined;
        }
        isUsed = true;
        return value;
    });
    return isRemoved && !isUsed ? newBody : undefined;
}
/** Before 26.7, managing the realm gave access to the Organizations and to the Workflows. */
async function addRolesIntroducedIn26_7(response) {
    if (!response.ok) {
        return response;
    }
    const whoAmI = await response.json();
    for (const roles of Object.values(whoAmI.realm_access)) {
        if (roles.includes("manage-realm")) {
            roles.push("query-organizations", "view-organizations", "manage-organizations", "realm-admin");
        }
    }
    return toJsonResponse(whoAmI);
}
/** Before 26.8, the "Used by" of an authentication flow was a list of names. */
async function addIdsToUsedBy(response) {
    if (!response.ok) {
        return response;
    }
    const usedBy = await response.json();
    return toJsonResponse(usedBy.map(entry => (typeof entry === "string" ? { id: null, label: entry } : entry)));
}
/**
 * Before 26.8, an identity provider could only be linked to one organization, and its users always
 * became managed members.
 */
async function addOrganizationLinks(response) {
    if (!response.ok) {
        return response;
    }
    const data = await response.json();
    const addLinks = (idp) => idp.organizationId === undefined || idp.organizationLinks !== undefined
        ? idp
        : {
            ...idp,
            organizationLinks: [
                {
                    organizationId: idp.organizationId,
                    autoMembership: true,
                    membershipType: "MANAGED"
                }
            ]
        };
    return toJsonResponse(Array.isArray(data) ? data.map(addLinks) : addLinks(data));
}
/** Obtains the same result with the endpoints that the older servers have. */
function getFallback(params) {
    const { method, path, searchParams, body, previousWrite, call } = params;
    /** Returns, for each client that has some of the roles, its clientId by id */
    const getClientIds = async (roles) => {
        const ids = new Set(roles.filter(role => role.clientRole).map(role => role.containerId));
        return new Map(await Promise.all([...ids].map(async (id) => {
            // NOTE: The admin might not be allowed to see the client.
            const client = await call(`clients/${id}`).catch(() => ({ clientId: id }));
            return [id, client.clientId];
        })));
    };
    // Path of the roles of a user, a group, a client scope or a client.
    const getRolesPath = (type, id) => {
        switch (type) {
            case "users":
            case "groups":
                return `${type}/${id}/role-mappings`;
            case "clientScopes":
                return `client-scopes/${id}/scope-mappings`;
            default:
                return `${type}/${id}/scope-mappings`;
        }
    };
    let match;
    // Client > Client scopes > Add client scope (26.8)
    if (method === "GET" && /^clients\/[^/]+\/available-client-scopes$/.test(path)) {
        return () => call("client-scopes");
    }
    // User > Identity provider links (26.8)
    if (method === "GET" && (match = path.match(/^users\/([^/]+)\/federated-identity-links$/))) {
        const [, userId] = match;
        return async () => {
            var _a, _b, _c;
            const links = await call(`users/${userId}/federated-identity`);
            const toRepresentation = (idp, link) => {
                var _a;
                return ({
                    identityProvider: idp.alias,
                    providerId: idp.providerId,
                    displayName: idp.displayName || idp.alias,
                    social: !["oidc", "keycloak-oidc", "saml"].includes((_a = idp.providerId) !== null && _a !== void 0 ? _a : ""),
                    userId: link === null || link === void 0 ? void 0 : link.userId,
                    userName: link === null || link === void 0 ? void 0 : link.userName
                });
            };
            if (searchParams.get("linked") !== "false") {
                return Promise.all(links.map(async (link) => {
                    const alias = link.identityProvider;
                    const idp = await call(`identity-provider/instances/${encodeURIComponent(alias)}`).catch(() => ({ alias }));
                    return toRepresentation(idp, link);
                }));
            }
            const search = encodeURIComponent((_a = searchParams.get("search")) !== null && _a !== void 0 ? _a : "");
            const first = Number((_b = searchParams.get("first")) !== null && _b !== void 0 ? _b : 0);
            const max = Number((_c = searchParams.get("max")) !== null && _c !== void 0 ? _c : 100);
            const idps = await call(`identity-provider/instances?briefRepresentation=true&realmOnly=true&max=1000&search=${search}`);
            return idps
                .filter(idp => idp.enabled !== false)
                .filter(idp => !links.some(link => link.identityProvider === idp.alias))
                .slice(first, first + max)
                .map(idp => toRepresentation(idp));
        };
    }
    // Role mapping, inherited roles included (26.6)
    if (method === "GET" && (match = path.match(/^ui-ext\/effective-roles-all\/(\w+)\/([^/]+)$/))) {
        const [, type, id] = match;
        const sort = (roles) => roles.sort((a, b) => { var _a, _b; return ((_a = a.client) !== null && _a !== void 0 ? _a : "").localeCompare((_b = b.client) !== null && _b !== void 0 ? _b : "") || a.name.localeCompare(b.name); });
        if (type === "roles") {
            return async () => {
                const roles = new Map();
                const visit = async (role) => {
                    if (roles.has(role.id)) {
                        return;
                    }
                    roles.set(role.id, role);
                    if (role.composite) {
                        const children = await call(`roles-by-id/${role.id}/composites`);
                        await Promise.all(children.map(visit));
                    }
                };
                await visit(await call(`roles-by-id/${id}`));
                const clientIds = await getClientIds([...roles.values()]);
                return sort([...roles.values()].map(({ id, name, description, clientRole, containerId }) => ({
                    id,
                    name,
                    description,
                    clientRole,
                    ...(clientRole && { client: clientIds.get(containerId), clientId: containerId })
                })));
            };
        }
        return async () => {
            const [realmRoles, clientRoles] = await Promise.all([
                call(`${getRolesPath(type, id)}/realm/composite`),
                call(`ui-ext/effective-roles/${type}/${id}`)
            ]);
            return sort([
                ...realmRoles.map(({ id, name, description }) => ({
                    id,
                    name,
                    description,
                    clientRole: false
                })),
                ...clientRoles.map(({ id, role, description, client, clientId }) => ({
                    id,
                    name: role,
                    description,
                    clientRole: true,
                    client,
                    clientId
                }))
            ]);
        };
    }
    // Role > Associated roles (26.6)
    if (method === "GET" && (match = path.match(/^ui-ext\/role-mappings\/roles\/([^/]+)$/))) {
        const [, roleId] = match;
        return async () => {
            const roles = await call(`roles-by-id/${roleId}/composites`);
            const clientIds = await getClientIds(roles);
            return {
                realmMappings: roles.filter(role => !role.clientRole),
                clientMappings: Object.fromEntries([...clientIds].map(([id, client]) => [
                    client,
                    { id, client, mappings: roles.filter(role => role.containerId === id) }
                ]))
            };
        };
    }
    // Role mapping > Unassign (26.6)
    if (method === "POST" && (match = path.match(/^ui-ext\/role-mapping-delete\/(\w+)\/([^/]+)$/))) {
        const [, type, id] = match;
        return async () => {
            const roles = JSON.parse(body);
            const remove = (path, rolesToRemove) => call(path, "DELETE", rolesToRemove.map(({ roleId, roleName }) => ({ id: roleId, name: roleName })));
            if (type === "roles") {
                await remove(`roles-by-id/${id}/composites`, roles);
                return;
            }
            for (const clientId of new Set(roles.map(role => role.clientId || undefined))) {
                await remove(`${getRolesPath(type, id)}/${clientId === undefined ? "realm" : `clients/${clientId}`}`, roles.filter(role => (role.clientId || undefined) === clientId));
            }
        };
    }
    // Organization > Identity providers > Link or edit (26.8)
    if (method === "PUT" &&
        (match = path.match(/^(organizations\/[^/]+\/identity-providers)\/[^/]+$/))) {
        const [, linksPath] = match;
        return async () => {
            const { autoMembership, membershipType } = JSON.parse(body);
            // It's how the older servers always behave, see addOrganizationLinks().
            if (autoMembership && membershipType === "MANAGED") {
                return;
            }
            // The UI has just linked the provider. It worked, and the list will show the actual membership.
            if (previousWrite === `POST ${linksPath}`) {
                return;
            }
            throw new Response(JSON.stringify({
                errorMessage: "Before Keycloak 26.8, the users of an identity provider always join as managed members."
            }), { status: 400, headers: { "Content-Type": "application/json" } });
        };
    }
    return undefined;
}
//# sourceMappingURL=patchFetchForOlderKeycloak.js.map