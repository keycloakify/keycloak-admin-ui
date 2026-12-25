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
export function patchFetchForOlderKeycloak(params: { isKeycloak26_7OrNewer: boolean }) {
    const { isKeycloak26_7OrNewer } = params;

    // NOTE: DPoP is already in place at this point, it signs the requests made with realFetch.
    const realFetch = window.fetch;

    let lastWrite: string | undefined = undefined;

    const patchedFetch: typeof window.fetch = async (input, init) => {
        if (input instanceof Request) {
            return realFetch(input, init);
        }

        const url = new URL(input, window.location.href);
        const method = (init?.method ?? "GET").toUpperCase();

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

        if (
            method === "GET" &&
            /^(organizations\/[^/]+\/identity-providers|identity-provider\/instances)(\/[^/]+)?$/.test(
                path
            )
        ) {
            return addOrganizationLinks(response);
        }

        if (response.status === 400 && typeof init?.body === "string") {
            return retryWithoutUnknownFields({ response, input, init, body: init.body });
        }

        if (!(await isUnknownEndpoint(response))) {
            return response;
        }

        const fallback = getFallback({
            method,
            path,
            searchParams: url.searchParams,
            body: init?.body,
            previousWrite,
            call: async (path, method = "GET", body) => {
                const headers = new Headers(init?.headers);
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
        } catch (error) {
            if (error instanceof Response) {
                return error;
            }
            throw error;
        }
    };

    async function retryWithoutUnknownFields(params: {
        response: Response;
        input: string | URL;
        init: RequestInit;
        body: string;
    }): Promise<Response> {
        const { input, init } = params;
        let { response, body } = params;

        // NOTE: The server reports the unknown fields one at a time.
        while (response.status === 400) {
            const field = (await response.clone().text()).match(/Unrecognized field \\?"(\w+)/)?.[1];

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

function toJsonResponse(data: unknown): Response {
    if (data === undefined) {
        return new Response(null, { status: 204 });
    }

    return new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json" }
    });
}

async function isUnknownEndpoint(response: Response): Promise<boolean> {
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
function removeFieldIfUnused(params: { body: string; field: string }): string | undefined {
    const { body, field } = params;

    // NOTE: Added by addOrganizationLinks(), the server has it as organizationId.
    const isRedundant = field === "organizationLinks";

    const defaultValues: Record<string, unknown> = {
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

        if (
            isRedundant ||
            value === defaultValues[field] ||
            [false, 0, "", null, "not specified"].includes(value) ||
            (Array.isArray(value) && value.length === 0)
        ) {
            isRemoved = true;
            return undefined;
        }

        isUsed = true;
        return value;
    });

    return isRemoved && !isUsed ? newBody : undefined;
}

/** Before 26.7, managing the realm gave access to the Organizations and to the Workflows. */
async function addRolesIntroducedIn26_7(response: Response): Promise<Response> {
    if (!response.ok) {
        return response;
    }

    const whoAmI: { realm_access: Record<string, string[]> } = await response.json();

    for (const roles of Object.values(whoAmI.realm_access)) {
        if (roles.includes("manage-realm")) {
            roles.push(
                "query-organizations",
                "view-organizations",
                "manage-organizations",
                "realm-admin"
            );
        }
    }

    return toJsonResponse(whoAmI);
}

/** Before 26.8, the "Used by" of an authentication flow was a list of names. */
async function addIdsToUsedBy(response: Response): Promise<Response> {
    if (!response.ok) {
        return response;
    }

    const usedBy: (string | object)[] = await response.json();

    return toJsonResponse(
        usedBy.map(entry => (typeof entry === "string" ? { id: null, label: entry } : entry))
    );
}

/**
 * Before 26.8, an identity provider could only be linked to one organization, and its users always
 * became managed members.
 */
async function addOrganizationLinks(response: Response): Promise<Response> {
    if (!response.ok) {
        return response;
    }

    const data: unknown = await response.json();

    const addLinks = (idp: { organizationId?: string; organizationLinks?: unknown }) =>
        idp.organizationId === undefined || idp.organizationLinks !== undefined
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

    return toJsonResponse(Array.isArray(data) ? data.map(addLinks) : addLinks(data as object));
}

type Role = {
    id: string;
    name: string;
    description?: string;
    composite: boolean;
    clientRole: boolean;
    containerId: string;
};

/** Obtains the same result with the endpoints that the older servers have. */
function getFallback(params: {
    method: string;
    path: string;
    searchParams: URLSearchParams;
    body: RequestInit["body"];
    /** Example: "PUT users/xxx" */
    previousWrite: string | undefined;
    /** Path relative to /admin/realms/{realm}/, throws the Response if it's an error */
    call: (path: string, method?: "GET" | "DELETE", body?: unknown) => Promise<any>;
}): (() => Promise<unknown>) | undefined {
    const { method, path, searchParams, body, previousWrite, call } = params;

    /** Returns, for each client that has some of the roles, its clientId by id */
    const getClientIds = async (roles: Role[]): Promise<Map<string, string>> => {
        const ids = new Set(roles.filter(role => role.clientRole).map(role => role.containerId));

        return new Map(
            await Promise.all(
                [...ids].map(async id => {
                    // NOTE: The admin might not be allowed to see the client.
                    const client = await call(`clients/${id}`).catch(() => ({ clientId: id }));
                    return [id, client.clientId] as const;
                })
            )
        );
    };

    // Path of the roles of a user, a group, a client scope or a client.
    const getRolesPath = (type: string, id: string) => {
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

    let match: RegExpMatchArray | null;

    // Client > Client scopes > Add client scope (26.8)
    if (method === "GET" && /^clients\/[^/]+\/available-client-scopes$/.test(path)) {
        return () => call("client-scopes");
    }

    // User > Identity provider links (26.8)
    if (method === "GET" && (match = path.match(/^users\/([^/]+)\/federated-identity-links$/))) {
        const [, userId] = match;

        return async () => {
            type Link = { identityProvider: string; userId: string; userName: string };
            type IdentityProvider = {
                alias: string;
                providerId?: string;
                displayName?: string;
                enabled?: boolean;
            };

            const links: Link[] = await call(`users/${userId}/federated-identity`);

            const toRepresentation = (idp: IdentityProvider, link?: Link) => ({
                identityProvider: idp.alias,
                providerId: idp.providerId,
                displayName: idp.displayName || idp.alias,
                social: !["oidc", "keycloak-oidc", "saml"].includes(idp.providerId ?? ""),
                userId: link?.userId,
                userName: link?.userName
            });

            if (searchParams.get("linked") !== "false") {
                return Promise.all(
                    links.map(async link => {
                        const alias = link.identityProvider;
                        const idp: IdentityProvider = await call(
                            `identity-provider/instances/${encodeURIComponent(alias)}`
                        ).catch(() => ({ alias }));

                        return toRepresentation(idp, link);
                    })
                );
            }

            const search = encodeURIComponent(searchParams.get("search") ?? "");
            const first = Number(searchParams.get("first") ?? 0);
            const max = Number(searchParams.get("max") ?? 100);

            const idps: IdentityProvider[] = await call(
                `identity-provider/instances?briefRepresentation=true&realmOnly=true&max=1000&search=${search}`
            );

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

        type EffectiveRole = {
            id: string;
            name: string;
            description?: string;
            clientRole: boolean;
            client?: string;
            clientId?: string;
        };

        const sort = (roles: EffectiveRole[]) =>
            roles.sort(
                (a, b) => (a.client ?? "").localeCompare(b.client ?? "") || a.name.localeCompare(b.name)
            );

        if (type === "roles") {
            return async () => {
                const roles = new Map<string, Role>();

                const visit = async (role: Role): Promise<void> => {
                    if (roles.has(role.id)) {
                        return;
                    }

                    roles.set(role.id, role);

                    if (role.composite) {
                        const children: Role[] = await call(`roles-by-id/${role.id}/composites`);
                        await Promise.all(children.map(visit));
                    }
                };

                await visit(await call(`roles-by-id/${id}`));

                const clientIds = await getClientIds([...roles.values()]);

                return sort(
                    [...roles.values()].map(({ id, name, description, clientRole, containerId }) => ({
                        id,
                        name,
                        description,
                        clientRole,
                        ...(clientRole && { client: clientIds.get(containerId), clientId: containerId })
                    }))
                );
            };
        }

        return async () => {
            const [realmRoles, clientRoles]: [
                Role[],
                { id: string; role: string; description?: string; client: string; clientId: string }[]
            ] = await Promise.all([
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
            const roles: Role[] = await call(`roles-by-id/${roleId}/composites`);

            const clientIds = await getClientIds(roles);

            return {
                realmMappings: roles.filter(role => !role.clientRole),
                clientMappings: Object.fromEntries(
                    [...clientIds].map(([id, client]) => [
                        client,
                        { id, client, mappings: roles.filter(role => role.containerId === id) }
                    ])
                )
            };
        };
    }

    // Role mapping > Unassign (26.6)
    if (method === "POST" && (match = path.match(/^ui-ext\/role-mapping-delete\/(\w+)\/([^/]+)$/))) {
        const [, type, id] = match;

        return async () => {
            const roles: { roleId: string; roleName: string; clientId?: string }[] = JSON.parse(
                body as string
            );

            const remove = (path: string, rolesToRemove: typeof roles) =>
                call(
                    path,
                    "DELETE",
                    rolesToRemove.map(({ roleId, roleName }) => ({ id: roleId, name: roleName }))
                );

            if (type === "roles") {
                await remove(`roles-by-id/${id}/composites`, roles);
                return;
            }

            for (const clientId of new Set(roles.map(role => role.clientId || undefined))) {
                await remove(
                    `${getRolesPath(type, id)}/${clientId === undefined ? "realm" : `clients/${clientId}`}`,
                    roles.filter(role => (role.clientId || undefined) === clientId)
                );
            }
        };
    }

    // Organization > Identity providers > Link or edit (26.8)
    if (
        method === "PUT" &&
        (match = path.match(/^(organizations\/[^/]+\/identity-providers)\/[^/]+$/))
    ) {
        const [, linksPath] = match;

        return async () => {
            const { autoMembership, membershipType } = JSON.parse(body as string);

            // It's how the older servers always behave, see addOrganizationLinks().
            if (autoMembership && membershipType === "MANAGED") {
                return;
            }

            // The UI has just linked the provider. It worked, and the list will show the actual membership.
            if (previousWrite === `POST ${linksPath}`) {
                return;
            }

            throw new Response(
                JSON.stringify({
                    errorMessage:
                        "Before Keycloak 26.8, the users of an identity provider always join as managed members."
                }),
                { status: 400, headers: { "Content-Type": "application/json" } }
            );
        };
    }

    return undefined;
}
