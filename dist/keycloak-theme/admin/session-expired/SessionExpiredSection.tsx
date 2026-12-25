import { useSearchParams } from "react-router-dom";
import { SessionExpiredPage } from "../../shared/SessionExpiredPage";
import { DEFAULT_LOCALE } from "../i18n/constants";

export default function SessionExpiredSection() {
    const [searchParams] = useSearchParams();

    // NOTE: Anyone can forge a link to this page, its parameters can't be trusted.
    const returnToUrl = searchParams.get("returnToUrl") ?? "";
    const language = searchParams.get("language") ?? "";

    // The Admin Console uses a hash router: all its URLs are the one of this document plus a fragment.
    const consoleUrl = location.href.split("#")[0];

    return (
        <SessionExpiredPage
            returnToUrl={returnToUrl.split("#")[0] === consoleUrl ? returnToUrl : consoleUrl}
            language={/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]+)*$/.test(language) ? language : DEFAULT_LOCALE}
        />
    );
}
