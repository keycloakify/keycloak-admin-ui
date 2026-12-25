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
export declare function patchFetchForOlderKeycloak(params: {
    isKeycloak26_7OrNewer: boolean;
}): void;
