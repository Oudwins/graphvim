{
  lib,
  stdenvNoCC,
  buildGoModule,
  fetchPnpmDeps,
  pnpmConfigHook,
  pnpm,
  nodejs,
  makeWrapper,
  gitMinimal,
  gh,
  version ? "dev",
}:

let
  fs = lib.fileset;
  root = ../.;

  # Every file outside installed packages and build output, at any depth.
  # fs.fileFilter only sees files, so it cannot leave out a folder.
  sources = fs.fromSource (
    lib.cleanSourceWith {
      src = root;
      filter =
        path: type:
        !(
          type == "directory"
          && builtins.elem (baseNameOf path) [
            "node_modules"
            "dist"
            "storybook-static"
          ]
        );
    }
  );

  # The web app and the workspace packages it imports. The filtered install
  # (pnpmWorkspaces) does not need the other members, such as apps/storybook.
  webSrc = fs.toSource {
    inherit root;
    fileset = fs.intersection sources (
      fs.unions [
        ../package.json
        ../pnpm-lock.yaml
        ../pnpm-workspace.yaml
        ../tsconfig.base.json
        ../apps/web
        ../packages
      ]
    );
  };

  # The Go tests compare generated files against packages/protocol/src,
  # schemas/ and skill/, so they are part of the Go source too.
  goSrc = fs.toSource {
    inherit root;
    fileset = fs.unions [
      (fs.difference ../apps/server ../apps/server/internal/assets/dist)
      ../apps/server/internal/assets/dist/graphvim-embed.txt
      ../packages/protocol/src
      ../schemas
      ../skill
    ];
  };

  web = stdenvNoCC.mkDerivation (finalAttrs: {
    # Unversioned so it is only rebuilt when its source changes.
    name = "graphvim-web";
    src = webSrc;

    pnpmWorkspaces = [ "@graphvim/web..." ];
    pnpmDeps = fetchPnpmDeps {
      inherit (finalAttrs) src pnpmWorkspaces;
      pname = finalAttrs.name;
      inherit pnpm;
      fetcherVersion = 5;
      hash = "sha256-QAuGHC6LrXt27+9K/nPrv9Z+kFcyR/b9H4juyYlINZs=";
    };

    nativeBuildInputs = [
      nodejs
      pnpm
      pnpmConfigHook
    ];

    buildPhase = ''
      runHook preBuild
      pnpm --filter @graphvim/web build
      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall
      cp -r apps/server/internal/assets/dist $out
      runHook postInstall
    '';
  });
in
buildGoModule {
  pname = "graphvim";
  inherit version;
  src = goSrc;
  modRoot = "apps/server";
  vendorHash = "sha256-ocLZjQUsYdaWQ+BA29ZEiLpUkKOAwIdeZtVrM05/k+E=";
  # Unversioned so the modules are only fetched again when go.sum changes.
  overrideModAttrs = _: { name = "graphvim-go-modules"; };
  # The code generator; its output is checked in.
  excludedPackages = [ "internal/gen/cmd" ];

  nativeBuildInputs = [ makeWrapper ];
  nativeCheckInputs = [ gitMinimal ];

  preBuild = ''
    rm -rf internal/assets/dist
    cp -r ${web} internal/assets/dist
    chmod -R u+w internal/assets/dist
  '';

  ldflags = [
    "-s"
    "-X github.com/Oudwins/graphvim/apps/server/internal/cli.Version=${version}"
  ];

  # The ldflags also apply to `go test`, and this case expects the unset
  # version "dev".
  checkFlags = [ "-skip=^TestCommands$/^version$" ];

  postInstall = ''
    mv $out/bin/server $out/bin/graphvim
    install -Dm644 internal/skill/SKILL.md $out/share/graphvim/skills/pr-review-doc/SKILL.md
    wrapProgram $out/bin/graphvim --suffix PATH : ${
      lib.makeBinPath [
        gitMinimal
        gh
      ]
    }
  '';

  passthru = { inherit web; };

  meta = {
    description = "Keyboard-driven PR review tool: a loopback daemon and CLI with an embedded web UI";
    mainProgram = "graphvim";
    platforms = lib.platforms.linux ++ lib.platforms.darwin;
  };
}
