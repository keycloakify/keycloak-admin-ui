import { downloadAndExtractArchive } from "./tools/downloadAndExtractArchive";
import {
    join as pathJoin,
    relative as pathRelative,
    sep as pathSep,
    basename as pathBasename,
    dirname as pathDirname
} from "path";
import { getThisCodebaseRootDirPath } from "./tools/getThisCodebaseRootDirPath";
import { getProxyFetchOptions } from "./tools/fetchProxyOptions";
import { transformCodebase } from "./tools/transformCodebase";
import { isInside } from "./tools/isInside";
import { assert, is, type Equals } from "tsafe/assert";
import fetch from "make-fetch-happen";
import * as fs from "fs";
import chalk from "chalk";
import child_process from "child_process";
import { id } from "tsafe/id";
import { z } from "zod";

(async () => {
    const { parsedPackageJson } = (() => {
        type ParsedPackageJson = {
            name: string;
            version: string;
            repository: Record<string, unknown>;
            license: string;
            author: string;
            homepage: string;
            keywords: string[];
            dependencies?: Record<string, string>;
        };

        const zParsedPackageJson = (() => {
            type TargetType = ParsedPackageJson;

            const zTargetType = z.object({
                name: z.string(),
                version: z.string(),
                repository: z.record(z.unknown()),
                license: z.string(),
                author: z.string(),
                homepage: z.string(),
                keywords: z.array(z.string()),
                dependencies: z.record(z.string()).optional()
            });

            type InferredType = z.infer<typeof zTargetType>;

            assert<Equals<ParsedPackageJson, InferredType>>;

            return id<z.ZodType<TargetType>>(zTargetType);
        })();

        assert<Equals<z.TypeOf<typeof zParsedPackageJson>, ParsedPackageJson>>;

        const parsedPackageJson = JSON.parse(
            fs.readFileSync(pathJoin(getThisCodebaseRootDirPath(), "package.json")).toString("utf8")
        );

        zParsedPackageJson.parse(parsedPackageJson);

        assert(is<ParsedPackageJson>(parsedPackageJson));

        return { parsedPackageJson };
    })();

    const keycloakVersion = (() => {
        const major = parsedPackageJson.version.split(".")[0];

        return `${parseInt(major[0] + major[1])}.${parseInt(major[2] + major[3])}.${parseInt(major[4] + major[5])}`;
    })();

    const fetchOptions = getProxyFetchOptions({
        npmConfigGetCwd: getThisCodebaseRootDirPath()
    });

    const cacheDirPath = pathJoin(getThisCodebaseRootDirPath(), "node_modules", ".cache", "scripts");

    const { extractedDirPath } = await downloadAndExtractArchive({
        url: `https://github.com/keycloak/keycloak/archive/refs/tags/${keycloakVersion}.zip`,
        cacheDirPath,
        fetchOptions,
        uniqueIdOfOnArchiveFile: "download_keycloak-admin-ui-sources",
        onArchiveFile: async ({ fileRelativePath, readFile, writeFile }) => {
            fileRelativePath = fileRelativePath.split(pathSep).slice(1).join(pathSep);

            if (/\.test\.[a-z0-9]{2,3}/.test(fileRelativePath)) {
                return;
            }

            {
                const dirPath = pathJoin("js", "apps", "admin-ui");

                if (
                    !isInside({
                        filePath: fileRelativePath,
                        dirPath
                    })
                ) {
                    return;
                }

                fileRelativePath = pathRelative(dirPath, fileRelativePath);
            }

            if (fileRelativePath === "package.json") {
                const version = JSON.parse((await readFile()).toString("utf8"))["version"];

                const pkgStr = await fetch(
                    `https://unpkg.com/@keycloak/keycloak-admin-ui@${version}/package.json`,
                    fetchOptions
                ).then(response => response.text());

                await writeFile({
                    fileRelativePath: "package.json",
                    modifiedData: Buffer.from(pkgStr, "utf8")
                });

                return;
            }

            {
                const dirPath = "src";

                if (
                    !isInside({
                        filePath: fileRelativePath,
                        dirPath
                    })
                ) {
                    return;
                }

                fileRelativePath = pathRelative(dirPath, fileRelativePath);
            }

            if (fileRelativePath === "index.ts") {
                return;
            }

            if (fileRelativePath === "vite-env.d.ts") {
                return;
            }

            if (!fileRelativePath.endsWith(".ts") && !fileRelativePath.endsWith(".tsx")) {
                await writeFile({ fileRelativePath });
                return;
            }

            if (fileRelativePath === "main.tsx") {
                return;
            }

            let modifiedSourceCode = (await readFile()).toString("utf8");

            modifiedSourceCode = modifiedSourceCode.replaceAll(
                `"@keycloak/keycloak-ui-shared"`,
                `"${new Array(fileRelativePath.split(pathSep).length).fill("..").join("/") || ".."}/shared/keycloak-ui-shared"`
            );

            if (fileRelativePath === pathJoin("i18n", "i18n.ts")) {
                modifiedSourceCode = modifiedSourceCode.replace(
                    `// @ts-ignore imported by rollup plugin
import code from "message-bundle";`,
                    ""
                );
                modifiedSourceCode = modifiedSourceCode.replace(
                    `if (
        process.env.NODE_ENV === "development" &&
        import.meta.env.VITE_REALM_OVERRIDES === undefined
      ) {
        return code;
      }`,
                    ""
                );
            }

            for (const name of ["react-core", "react-icons", "react-styles", "react-table"]) {
                modifiedSourceCode = modifiedSourceCode.replaceAll(
                    `"@patternfly/${name}"`,
                    `"${new Array(fileRelativePath.split(pathSep).length).fill("..").join("/") || ".."}/shared/@patternfly/${name}"`
                );
            }

            if (modifiedSourceCode.includes("environment.resourceUrl")) {
                switch (fileRelativePath) {
                    case "PageHeader.tsx":
                        for (const [search, replace] of [
                            [undefined, `import logoSvgUrl from "./assets/logo.svg";`],
                            [`const logo = environment.logo || "/logo.svg";`, ""],
                            [
                                `customLogo?.trim()
          ? customLogo
          : joinPath(environment.resourceUrl, logo)`,
                                "customLogo?.trim() ? customLogo : logoSvgUrl"
                            ]
                        ] as const) {
                            const sourceCode_before = modifiedSourceCode;

                            const sourceCode_after: string =
                                search === undefined
                                    ? [replace, modifiedSourceCode].join("\n")
                                    : modifiedSourceCode.replace(search, replace);

                            assert(sourceCode_before !== sourceCode_after);

                            modifiedSourceCode = sourceCode_after;
                        }
                        break;
                    case pathJoin("dashboard", "Dashboard.tsx"):
                        for (const [search, replace] of [
                            [undefined, `import iconSvgUrl from "../assets/icon.svg";`],
                            [
                                `const brandImage = environment.logo ? environment.logo : "/icon.svg";`,
                                ""
                            ],
                            [`src={environment.resourceUrl + brandImage}`, `src={iconSvgUrl}`]
                        ] as const) {
                            const sourceCode_before = modifiedSourceCode;

                            const sourceCode_after: string =
                                search === undefined
                                    ? [replace, modifiedSourceCode].join("\n")
                                    : modifiedSourceCode.replace(search, replace);

                            assert(sourceCode_before !== sourceCode_after);

                            modifiedSourceCode = sourceCode_after;
                        }
                        break;
                    case pathJoin("realm-settings", "themes", "QuickTheme.tsx"):
                        for (const [search, replace] of [
                            [undefined, `import loginCss from "../../assets/theme/login.css?raw";`],
                            [
                                `    const loginCss = (
      await fetch(joinPath(environment.resourceUrl, "/theme/login.css"))
    ).text();
    zip.file("theme/quick-theme/common/resources/css/styles.css", loginCss);`,
                                `    zip.file("theme/quick-theme/common/resources/css/styles.css", loginCss);`
                            ]
                        ] as const) {
                            const sourceCode_before = modifiedSourceCode;

                            const sourceCode_after: string =
                                search === undefined
                                    ? [replace, modifiedSourceCode].join("\n")
                                    : modifiedSourceCode.replace(search, replace);

                            assert(sourceCode_before !== sourceCode_after);

                            modifiedSourceCode = sourceCode_after;
                        }
                        break;
                }

                assert(!modifiedSourceCode.includes("environment.resourceUrl"));
            }

            if (fileRelativePath === "App.tsx") {
                modifiedSourceCode = [
                    'import { SessionExpirationWarningOverlay } from "../shared/SessionExpirationWarningOverlay";',
                    'import { createPath } from "react-router-dom";',
                    'import { i18n } from "./i18n/i18n";',
                    'import { toSessionExpired } from "./session-expired/routes/SessionExpired";',
                    modifiedSourceCode
                ].join("\n");
                const before = modifiedSourceCode;
                modifiedSourceCode = modifiedSourceCode.replace(
                    `</Flex>
      </AppContexts>`,
                    `</Flex>
        <SessionExpirationWarningOverlay
          warnUserSecondsBeforeAutoLogout={45}
          autoLogout_returnToUrl={() => {
            const to = toSessionExpired({
              returnToUrl: location.href,
              language: i18n.language,
            });

            return new URL("#" + createPath(to), location.href).href;
          }}
        />
      </AppContexts>`
                );
                assert(modifiedSourceCode !== before);
            }

            if (fileRelativePath === "admin-client.tsx") {
                let before = modifiedSourceCode;
                modifiedSourceCode = modifiedSourceCode.replace(
                    `import type Keycloak from "keycloak-js";`,
                    `import type { Keycloak } from "oidc-spa/keycloak-js";`
                );
                assert(modifiedSourceCode !== before);
            }

            assert(!modifiedSourceCode.includes(`"keycloak-js"`));

            await writeFile({
                fileRelativePath,
                modifiedData: Buffer.from(
                    ["/* eslint-disable */", "", "// @ts-nocheck", "", modifiedSourceCode].join("\n"),
                    "utf8"
                )
            });
        }
    });

    const distDirPath = pathJoin(getThisCodebaseRootDirPath(), "dist");

    if (fs.existsSync(distDirPath)) {
        fs.rmSync(distDirPath, { recursive: true });
    }

    child_process.execSync(`npx tsc`, { cwd: getThisCodebaseRootDirPath() });

    const keycloakThemeDirPath = pathJoin(distDirPath, "keycloak-theme");
    const adminDirPath = pathJoin(keycloakThemeDirPath, "admin");

    let packageJson_keycloakAdminUi: string | undefined = undefined;

    transformCodebase({
        srcDirPath: extractedDirPath,
        destDirPath: adminDirPath,
        transformSourceCode: ({ fileRelativePath, sourceCode }) => {
            if (fileRelativePath === "package.json") {
                packageJson_keycloakAdminUi = sourceCode.toString("utf8");
                return;
            }

            return { modifiedSourceCode: sourceCode };
        }
    });

    assert(packageJson_keycloakAdminUi !== undefined);

    const parsedPackageJson_keycloakAdminUi = await (async () => {
        type ParsedPackageJson = {
            version: string;
            dependencies?: Record<string, string>;
            peerDependencies?: Record<string, string>;
            devDependencies?: Record<string, string>;
        };

        const zParsedPackageJson = (() => {
            type TargetType = ParsedPackageJson;

            const zTargetType = z.object({
                version: z.string(),
                dependencies: z.record(z.string()).optional(),
                peerDependencies: z.record(z.string()).optional(),
                devDependencies: z.record(z.string()).optional()
            });

            type InferredType = z.infer<typeof zTargetType>;

            assert<Equals<ParsedPackageJson, InferredType>>;

            return id<z.ZodType<TargetType>>(zTargetType);
        })();

        assert<Equals<z.TypeOf<typeof zParsedPackageJson>, ParsedPackageJson>>;

        const parsedPackageJson: unknown = JSON.parse(packageJson_keycloakAdminUi);

        zParsedPackageJson.parse(parsedPackageJson);

        assert(is<ParsedPackageJson>(parsedPackageJson));

        return parsedPackageJson;
    })();

    transformCodebase({
        srcDirPath: pathJoin(getThisCodebaseRootDirPath(), "keycloak-theme"),
        destDirPath: keycloakThemeDirPath
    });

    {
        const messagesDirBasename = "messages";
        const publicDirBasename = "public";

        const { extractedDirPath } = await downloadAndExtractArchive({
            url: `https://repo1.maven.org/maven2/org/keycloak/keycloak-admin-ui/${keycloakVersion}/keycloak-admin-ui-${parsedPackageJson_keycloakAdminUi.version}.jar`,
            cacheDirPath,
            fetchOptions,
            uniqueIdOfOnArchiveFile: "i18n_messages_and_public_assets",
            onArchiveFile: async ({ fileRelativePath, writeFile }) => {
                i18n_messages: {
                    const dirRelativePath = pathJoin("theme", "keycloak.v2", "admin", "messages");

                    if (
                        !isInside({
                            dirPath: dirRelativePath,
                            filePath: fileRelativePath
                        })
                    ) {
                        break i18n_messages;
                    }

                    await writeFile({
                        fileRelativePath: pathJoin(
                            messagesDirBasename,
                            pathRelative(dirRelativePath, fileRelativePath)
                        )
                    });
                }

                public_assets: {
                    const dirRelativePath = pathJoin("theme", "keycloak.v2", "admin", "resources");

                    if (
                        !isInside({
                            dirPath: dirRelativePath,
                            filePath: fileRelativePath
                        })
                    ) {
                        break public_assets;
                    }

                    if (
                        isInside({
                            dirPath: pathJoin(dirRelativePath, "assets"),
                            filePath: fileRelativePath
                        })
                    ) {
                        return;
                    }

                    if (
                        isInside({
                            dirPath: pathJoin(dirRelativePath, ".vite"),
                            filePath: fileRelativePath
                        })
                    ) {
                        return;
                    }

                    if (pathBasename(fileRelativePath) === "robots.txt") {
                        return;
                    }

                    await writeFile({
                        fileRelativePath: pathJoin(
                            publicDirBasename,
                            pathRelative(dirRelativePath, fileRelativePath)
                        )
                    });
                }
            }
        });

        {
            const destDirPath = pathJoin(adminDirPath, "i18n");

            transformCodebase({
                srcDirPath: pathJoin(extractedDirPath, messagesDirBasename),
                destDirPath,
                transformSourceCode: ({ filePath, sourceCode }) => {
                    const basename = pathBasename(filePath);

                    const match = basename.match(/^messages_([^.]+)\.properties$/);

                    assert(match !== null);

                    const locale = match[1];

                    return {
                        modifiedSourceCode: Buffer.from(
                            [
                                `# IMPORTANT: This file contains the base translation. Modifying it directly is not recommended.`,
                                `# To override or add custom messages, create a file named messages_${locale}_override.properties in the same directory.`,
                                `# This file will be automatically loaded and merged with the base translation.`,
                                `# If you're implementing theme variants, you can also create variant-specific \`.properties\` files.`,
                                `# For example let's say you have defined \`themeName: ["vanilla", "chocolate"]\` then you can create the following files:`,
                                `# messages_${locale}_override_vanilla.properties`,
                                `# messages_${locale}_override_chocolate.properties`,
                                "",
                                sourceCode.toString("utf8")
                            ].join("\n"),
                            "utf8"
                        )
                    };
                }
            });
        }

        transformCodebase({
            srcDirPath: pathJoin(extractedDirPath, publicDirBasename),
            destDirPath: pathJoin(adminDirPath, "assets")
        });
    }

    {
        const loginCssFilePath = pathJoin(adminDirPath, "assets", "theme", "login.css");

        {
            const dirPath = pathDirname(loginCssFilePath);

            if (!fs.existsSync(dirPath)) {
                fs.mkdirSync(dirPath, { recursive: true });
            }
        }

        fs.writeFileSync(
            pathJoin(adminDirPath, "assets", "theme", "login.css"),
            Buffer.from(
                ["/* Custom styles automatically added to the theme generated with QuickThemes */"].join(
                    " "
                )
            )
        );
    }

    fs.writeFileSync(
        pathJoin(distDirPath, "package.json"),
        Buffer.from(
            JSON.stringify(
                {
                    name: parsedPackageJson.name,
                    main: "index.js",
                    types: "index.d.ts",
                    version: parsedPackageJson.version,
                    repository: parsedPackageJson.repository,
                    license: parsedPackageJson.license,
                    author: parsedPackageJson.author,
                    homepage: parsedPackageJson.homepage,
                    keywords: parsedPackageJson.keywords,
                    dependencies: parsedPackageJson.dependencies,
                    peerDependencies: await (async () => {
                        const peerDependencies = Object.fromEntries(
                            Object.entries({
                                ...parsedPackageJson_keycloakAdminUi.dependencies,
                                ...parsedPackageJson_keycloakAdminUi.peerDependencies
                            }).filter(([name]) => {
                                if (name === "admin-ui") {
                                    return false;
                                }
                                if (name === "react-dom") {
                                    return false;
                                }
                                if (name === "keycloak-js") {
                                    return false;
                                }
                                return true;
                            })
                        );

                        {
                            const name = "@keycloak/keycloak-ui-shared";

                            assert(peerDependencies[name] === keycloakVersion);

                            const name_keycloakify = name.replace("@keycloak", "@keycloakify");

                            const version_keycloakify = (
                                JSON.parse(
                                    child_process
                                        .execSync(`npm show ${name_keycloakify} versions --json`)
                                        .toString("utf8")
                                        .trim()
                                ) as string[]
                            )
                                .reverse()
                                .find(version_keycloakify =>
                                    version_keycloakify.startsWith(
                                        keycloakVersion
                                            .split(".")
                                            .map(n => n.padStart(2, "0"))
                                            .join("")
                                    )
                                );

                            assert(version_keycloakify !== undefined);

                            delete peerDependencies[name];
                            peerDependencies[name_keycloakify] = `~${version_keycloakify}`;
                        }

                        for (const name of Object.keys(peerDependencies)) {
                            const typeName = name.startsWith("@")
                                ? `@types/${name.substring(1).replace("/", "__")}`
                                : `@types/${name}`;

                            const versionRange =
                                parsedPackageJson_keycloakAdminUi.devDependencies?.[typeName];

                            if (versionRange === undefined) {
                                continue;
                            }

                            peerDependencies[typeName] = versionRange;
                        }

                        return peerDependencies;
                    })()
                },
                null,
                2
            ),
            "utf8"
        )
    );

    for (const fileBasename of ["README.md", "LICENSE"] as const) {
        fs.cpSync(
            pathJoin(getThisCodebaseRootDirPath(), fileBasename),
            pathJoin(distDirPath, fileBasename)
        );
    }

    transformCodebase({
        srcDirPath: pathJoin(getThisCodebaseRootDirPath(), "src"),
        destDirPath: pathJoin(distDirPath, "src")
    });

    console.log(
        chalk.green(
            `\n\nPulled @keycloak/keycloak-admin-ui@${parsedPackageJson_keycloakAdminUi.version} from keycloak version ${keycloakVersion}`
        )
    );
})();
