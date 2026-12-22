{ config, pkgs, user, ... }:

let
  dotfiles = "${config.home.homeDirectory}/.dotfiles";

  # pkgs.playwright ships no bin/ (it's the raw npm package, meant for other
  # nix derivations to consume) - wrap its cli.js ourselves and point it at
  # nix-built browsers (pkgs.playwright-driver.browsers) so there's no npx
  # cache and no runtime browser download, ever.
  playwright-cli = pkgs.writeShellScriptBin "playwright" ''
    export PLAYWRIGHT_BROWSERS_PATH=${pkgs.playwright-driver.browsers}
    export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
    exec ${pkgs.nodejs}/bin/node ${pkgs.playwright}/cli.js "$@"
  '';

  # `jp <agency slug> status`: June production questions from any folder, Claude Code's `!` included
  jp = pkgs.writeShellScriptBin "jp" ''
    exec bash ${config.home.homeDirectory}/Documents/JuneWS/Repos/June/tools/prod/prod.sh "$@"
  '';

  # `cmeter` (-w to watch): 5h and weekly limits for both claude code logins
  cmeter = pkgs.writeShellScriptBin "cmeter" ''
    exec ${pkgs.python3}/bin/python3 ${dotfiles}/home/bin/cmeter.py "$@"
  '';

  # nixpkgs marks abctl broken on Darwin because its telemetry test suite
  # reads real free-memory stats, which the sandboxed build can't do here -
  # the binary itself builds and runs fine, so skip checks instead.
  abctl-darwin = pkgs.abctl.overrideAttrs (old: {
    doCheck = false;
    meta = old.meta // { broken = false; };
  });
  # firstmate (~/Documents/firstmate) toolchain: release binaries, darwin-arm64 only.
  # bump: new version + the darwin-arm64 line of the release's checksums.txt
  kunchenBin = { pname, version, sha256 }: pkgs.stdenvNoCC.mkDerivation {
    inherit pname version;
    src = pkgs.fetchurl {
      url = "https://github.com/kunchenguid/${pname}/releases/download/v${version}/${pname}-v${version}-darwin-arm64.tar.gz";
      inherit sha256;
    };
    sourceRoot = ".";
    installPhase = "install -Dm755 ${pname} $out/bin/${pname}";
  };
  treehouse = kunchenBin {
    pname = "treehouse";
    version = "3.1.8";
    sha256 = "007c55c26e0bd8b672b1a917465f06c3f89d93a66cd171364ffb65743d268601";
  };
  no-mistakes = kunchenBin {
    pname = "no-mistakes";
    version = "1.106.1";
    sha256 = "3105ae3ffd9f5f6dc27674302dcd126a89ba9c23d43ecb8be5e266ac52f1472c";
  };
  # firstmate's npm tools, one tree. bump: versions in pkgs/firstmate-axi/package.json, `npm install --package-lock-only` there
  firstmate-axi = pkgs.buildNpmPackage {
    pname = "firstmate-axi";
    version = "0";
    src = ./pkgs/firstmate-axi;
    npmDeps = pkgs.importNpmLock { npmRoot = ./pkgs/firstmate-axi; };
    npmConfigHook = pkgs.importNpmLock.npmConfigHook;
    dontNpmBuild = true;
    nativeBuildInputs = [ pkgs.makeWrapper ];
    installPhase = ''
      mkdir -p $out/libexec/firstmate-axi $out/bin
      cp -r node_modules $out/libexec/firstmate-axi/
      for t in gh-axi chrome-devtools-axi tasks-axi quota-axi; do
        makeWrapper ${pkgs.nodejs}/bin/node $out/bin/$t --add-flags $out/libexec/firstmate-axi/node_modules/$t/dist/bin/$t.js
      done
      makeWrapper ${pkgs.nodejs}/bin/node $out/bin/lavish-axi --add-flags $out/libexec/firstmate-axi/node_modules/lavish-axi/dist/cli.mjs
    '';
  };
  # pi isn't in nixpkgs - build it from the lockfile in pkgs/pi.
  # bump: edit the version in pkgs/pi/package.json, `npm install --package-lock-only` there
  pi = pkgs.buildNpmPackage {
    pname = "pi-coding-agent";
    version = (builtins.fromJSON (builtins.readFile ./pkgs/pi/package.json)).dependencies."@earendil-works/pi-coding-agent";
    src = ./pkgs/pi;
    npmDeps = pkgs.importNpmLock { npmRoot = ./pkgs/pi; };
    npmConfigHook = pkgs.importNpmLock.npmConfigHook;
    dontNpmBuild = true;
    nativeBuildInputs = [ pkgs.makeWrapper ];
    installPhase = ''
      mkdir -p $out/lib $out/bin
      cp -r node_modules $out/lib/
      makeWrapper ${pkgs.nodejs}/bin/node $out/bin/pi \
        --add-flags $out/lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js
    '';
  };
  # nixpkgs trails upstream by weeks - build it from the lockfile in pkgs/gemini-cli, same as pi.
  # bump: edit the version in pkgs/gemini-cli/package.json, `npm install --package-lock-only` there
  gemini-cli = pkgs.buildNpmPackage {
    pname = "gemini-cli";
    version = (builtins.fromJSON (builtins.readFile ./pkgs/gemini-cli/package.json)).dependencies."@google/gemini-cli";
    src = ./pkgs/gemini-cli;
    npmDeps = pkgs.importNpmLock { npmRoot = ./pkgs/gemini-cli; };
    npmConfigHook = pkgs.importNpmLock.npmConfigHook;
    dontNpmBuild = true;
    nativeBuildInputs = [ pkgs.makeWrapper ];
    # vertex on the org's gcp project, set here so no other tool sees these vars
    installPhase = ''
      mkdir -p $out/libexec/gemini-cli $out/bin
      cp -r node_modules $out/libexec/gemini-cli/
      # vertex auth grants preview models, which the BAA excludes; build fails if upstream moves this
      files=$(grep -l 'this.setHasAccessToPreviewModel(true);' $out/libexec/gemini-cli/node_modules/@google/gemini-cli/bundle/*.js)
      substituteInPlace $files --replace-fail 'this.setHasAccessToPreviewModel(true);' 'this.setHasAccessToPreviewModel(false);'
      # its update notice names the command that updates this install
      substituteInPlace $out/libexec/gemini-cli/node_modules/@google/gemini-cli/bundle/*.js \
        --replace-quiet "npm install -g @google/gemini-cli@latest" "~/dotfiles/rebuild.sh"
      # it only trusts an rg beside its bundle or in system dirs, never one under /nix/store on PATH
      ln -s ${pkgs.ripgrep}/bin/rg $out/libexec/gemini-cli/node_modules/@google/gemini-cli/bundle/rg-darwin-${if pkgs.stdenv.hostPlatform.isAarch64 then "arm64" else "x64"}
      makeWrapper ${pkgs.nodejs}/bin/node $out/bin/gemini \
        --add-flags $out/libexec/gemini-cli/node_modules/@google/gemini-cli/bundle/gemini.js \
        --set-default GOOGLE_GENAI_USE_VERTEXAI true \
        --set-default GOOGLE_CLOUD_PROJECT june-510220 \
        --set-default GOOGLE_CLOUD_LOCATION global
    '';
  };
  # rea (reverse engineer anything) MCP server for gemini, built from github source, never the npm tarball.
  # bump: new tag's rev, hash = "" to read the right one. scripts off: frida's install downloads a prebuilt
  rea = let
    src = pkgs.fetchFromGitHub {
      owner = "morluto";
      repo = "rea";
      rev = "d74549e495c58eb4a560279fd9f05508401ea0a0"; # rea-agents-6.9.0
      hash = "sha256-n96fXl7OKRIlQ/nKGBDjN8kT4RIr2atgrQAU379lsoQ=";
    };
  in pkgs.buildNpmPackage {
    pname = "rea";
    version = "6.9.0";
    inherit src;
    nodejs = pkgs.nodejs_24;
    npmDeps = pkgs.importNpmLock { npmRoot = src; };
    npmConfigHook = pkgs.importNpmLock.npmConfigHook;
    npmFlags = [ "--ignore-scripts" ];
    env.TURBO_TELEMETRY_DISABLED = "1";
    buildPhase = ''
      runHook preBuild
      export HOME=$TMPDIR
      npm run build --ignore-scripts
      npm prune --omit=dev --ignore-scripts
      runHook postBuild
    '';
    nativeBuildInputs = [ pkgs.makeWrapper ];
    installPhase = ''
      mkdir -p $out/lib/rea $out/bin
      cp -r package.json dist scripts skills bridge native third_party node_modules $out/lib/rea/
      makeWrapper ${pkgs.nodejs_24}/bin/node $out/bin/rea --add-flags $out/lib/rea/scripts/rea.mjs
    '';
  };
in

{
  imports = [ ./skills.nix ];

  home.username = user;
  home.homeDirectory = "/Users/${user}";
  home.stateVersion = "24.11";
  home.packages = with pkgs; [
    # cli i use constantly
    ripgrep   # fast search
    fd        # fast find
    ast-grep  # structural search - matches syntax trees, not lines
    fzf       # fuzzy finder
    jq        # json on the command line
    lazygit
    gh        # GitHub CLI - git's credential.helper for github.com shells out to this
    railway   # Railway CLI - deploy logs/status for the apps hosted there
    google-cloud-sdk # gcloud - the Vertex project, service accounts and keys June's model calls ride on
    neovim
    tree-sitter # CLI nvim-treesitter shells out to for parsers without prebuilt binaries (e.g. luadoc)
    nodejs   # node + npm
    jp
    cmeter
    playwright-cli # `playwright screenshot <url> <file>` - browser verification for any app, see cleardesk-technical/patterns/browser-verification.md
    playwright-mcp # browser tools over MCP - the only hands Junebug (Snap's overnight QA) has
    agent-browser # driven browser for QA - open/snapshot/click/screenshot. what /ce-dogfood runs on
    opencode  # opencode CLI
    pi        # pi coding agent CLI
    treehouse     # git worktree pool - firstmate gives each crewmate one
    no-mistakes   # firstmate's validation pipeline: review, tests, push, PR
    firstmate-axi # gh-axi, chrome-devtools-axi, tasks-axi, quota-axi, lavish-axi - firstmate's agent CLIs
    gemini-cli # Google's coding agent CLI, on Vertex in the org's gcp project
    rea       # reverse engineer anything - MCP server gemini uses to study web apps and binaries
    uv        # Python package/venv manager - wshobson/agents' generator scripts shell out to `uv run`
    ngrok     # local tunnel - exposes localhost webhooks (e.g. Twilio inbound SMS) to the public internet
    twilio-cli # Twilio CLI - manage numbers/messaging, tail the debugger, from the terminal
    just # command runner - Snap's verb surface (`just up`), see Snap/justfile
    process-compose # supervises a Snap stack's processes (db, api, console, panel, tunnel)
    gitleaks  # secret scanner - Snap's pre-push hook refuses a push that carries a key
    graphviz  # `dot` - renders mingrammer/diagrams (Python) architecture diagrams
    ffmpeg    # chunks recordings and pulls frames - Riffrec capture analysis
    whisper-cpp  # `whisper-cli` - transcribes Snap's feedback recordings on this laptop, see June/tools/feedback/transcribe.sh
    abctl-darwin
    tun2socks  # userspace tun->socks5: laptop half of the pairvpn-clone tunnel (utun + gvisor netstack)
    xcodegen   # generates the pairvpn-clone phone app's .xcodeproj from project.yml
    # the font everything renders in
    nerd-fonts.hack
  ];
  fonts.fontconfig.enable = true;
  home.sessionVariables.EDITOR = "nvim";
  # app-installed clis (t3, herdr-core) link themselves here
  home.sessionPath = [ "$HOME/.local/bin" ];

  programs.zsh = {
    enable = true;
    autosuggestion.enable = true;      # ghost text from history
    syntaxHighlighting.enable = true;  # commands turn green when valid
    initContent = ''
      bindkey '^f' autosuggest-accept
    '';
    shellAliases = {
      ".." = "cd ..";
      add = "git add .";
      push = "git push";
      pull = "git pull";
      m = "git switch main";
      j = "just";
      gy = "gemini --yolo";
      cc = "claude --dangerously-skip-permissions --append-system-prompt-file ~/.claude/sr_opus_5_system_prompt.md";
      # cc on the API key from the keychain, billed to the key instead of the claude.ai login
      cc-api = "ANTHROPIC_API_KEY=$(security find-generic-password -ws anthropic) claude --dangerously-skip-permissions --append-system-prompt-file ~/.claude/sr_opus_5_system_prompt.md";
      # cc on the okf account, same config as cc
      cc-okf = "CLAUDE_CONFIG_DIR=$HOME/.claude-okf claude --dangerously-skip-permissions --append-system-prompt-file ~/.claude/sr_opus_5_system_prompt.md";
      # cc on june-510220's vertex under the google BAA, billed to gcp instead of the claude.ai login
      cc-hipaa = "CLAUDE_CODE_USE_VERTEX=1 ANTHROPIC_VERTEX_PROJECT_ID=june-510220 CLOUD_ML_REGION=global ANTHROPIC_DEFAULT_OPUS_MODEL=claude-opus-5-5 ANTHROPIC_DEFAULT_SONNET_MODEL=claude-sonnet-5-5 ANTHROPIC_DEFAULT_HAIKU_MODEL=claude-haiku-5-5 claude --dangerously-skip-permissions --append-system-prompt-file ~/.claude/sr_opus_5_system_prompt.md";
      # cc as firstmate's first mate; subshell so this shell's cwd stays put
      cc-fm = "(cd ~/Documents/firstmate && claude --dangerously-skip-permissions --append-system-prompt-file ~/.claude/sr_opus_5_system_prompt.md)";
      co = "codex --full-auto";
      # herdr app's terminal cli; the app updates the binary in place
      hc = "$HOME/.local/bin/herdr-core";
      # key stays in the keychain, only opencode sees it
      opencode = "OPENROUTER_API_KEY=$(security find-generic-password -ws openrouter) opencode";
    };
  };

  programs.starship = {
    enable = true;
    settings = {
      add_newline = false;
      format = "$directory$git_branch$git_status$cmd_duration$line_break$character";
      character = {
        success_symbol = "[❯](purple)";
        error_symbol = "[❯](red)";
      };
      cmd_duration.format = "[$duration]($style) ";
    };
  };

  # writes ~/.config/git/config; ~/.gitconfig keeps identity and credentials and wins on a clash
  programs.git = {
    enable = true;
    ignores = [ "**/.claude/settings.local.json" ];
  };

  # git diff, log, show and blame page through delta: line numbers, syntax colors
  programs.delta = {
    enable = true;
    enableGitIntegration = true;
    options = {
      line-numbers = true;
      navigate = true; # n and N jump between files
    };
  };

  # Edit-in-place: the real file stays in my repo, ~/.config just points at it.
  home.file.".config/wezterm".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/wezterm";
  home.file.".config/nvim".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/nvim";
  # per file: the app writes its own state and guide into the rest of the folder
  home.file.".config/herdr-app/keys.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/herdr-app/keys.json";
    force = true; # the running app recreates its own copy
  };
  home.file.".config/herdr-app/settings.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/herdr-app/settings.json";
    force = true; # the running app recreates its own copy
  };
  home.file.".config/herdr-app/layouts/work.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/herdr-app/layouts/work.json";
    force = true;
  };
  home.file.".config/herdr-app/mods/work-side" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/herdr-app/mods/work-side";
    force = true;
  };
  home.file.".config/herdr-app/mods/work-chats" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/herdr-app/mods/work-chats";
    force = true;
  };
  home.file.".config/herdr-app/mods/work-preview" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/herdr-app/mods/work-preview";
    force = true;
  };
  # a real folder, not a link: herdr only reloads changed frames in one
  home.file.".config/herdr-app/mods/work-preview-screen/main.js" = {
    source = ./home/.config/herdr-app/mods/work-preview-screen/main.js;
    force = true;
  };
  home.file.".config/herdr-app/mods/work-preview-screen/mod.json" = {
    source = ./home/.config/herdr-app/mods/work-preview-screen/mod.json;
    force = true;
  };
  home.file.".config/herdr-app/themes/dracula.json".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/herdr-app/themes/dracula.json";
  home.file.".config/herdr-app/themes/catppuccin-mocha.json" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/herdr-app/themes/catppuccin-mocha.json";
    force = true;
  };
  home.file.".claude/settings.json".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.claude/settings.json";
  home.file.".config/opencode/opencode.jsonc".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/opencode/opencode.jsonc";

  home.file.".claude/CLAUDE.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.claude/CLAUDE.md";
  home.file.".claude/sr_opus_5_system_prompt.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.claude/sr_opus_5_system_prompt.md";
  home.file.".claude/RTK.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.claude/RTK.md";
  # okf account: own login, everything else shared with ~/.claude
  home.file.".claude-okf/settings.json".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.claude/settings.json";
  home.file.".claude-okf/CLAUDE.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.claude/CLAUDE.md";
  home.file.".claude-okf/RTK.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.claude/RTK.md";
  home.file.".claude-okf/skills".source =
    config.lib.file.mkOutOfStoreSymlink "${config.home.homeDirectory}/.claude/skills";
  home.file.".claude-okf/plugins".source =
    config.lib.file.mkOutOfStoreSymlink "${config.home.homeDirectory}/.claude/plugins";
  home.file."Library/Application Support/rtk/filters.toml".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/rtk/filters.toml";
  home.file.".codex/AGENTS.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/AGENTS.md";
  home.file.".config/opencode/AGENTS.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/AGENTS.md";
  home.file.".gemini/AGENTS.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/AGENTS.md";
  home.file.".gemini/GEMINI.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.claude/sr_opus_5_system_prompt.md";
  home.file.".gemini/settings.json".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.gemini/settings.json";
  home.file.".gemini/policies".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.gemini/policies";
  home.file.".gemini/skills/reverse-engineer-anything".source =
    "${rea}/lib/rea/skills/reverse-engineer-anything";
  home.file.".pi/agent/AGENTS.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/AGENTS.md";
  home.file.".pi/agent/settings.json".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.pi/agent/settings.json";
  home.file.".pi/agent/models.json".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.pi/agent/models.json";
}
