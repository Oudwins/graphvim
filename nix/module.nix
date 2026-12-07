# The flake's packages give the package option its default.
{ packages }:
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.graphvim;
  json = pkgs.formats.json { };
  addr = "127.0.0.1:${toString cfg.port}";
  # The daemon shells out to gh and git, and launchd/systemd user units start
  # with a minimal PATH. The package falls back to its own gh and git, but the
  # user's (authenticated) gh comes first, after the agent chat's harnesses.
  servicePath = lib.concatStringsSep ":" (
    lib.optional (cfg.agentPackages != [ ]) (lib.makeBinPath cfg.agentPackages)
    ++ [
      "/run/current-system/sw/bin"
      "/etc/profiles/per-user/${config.home.username}/bin"
      "${config.home.profileDirectory}/bin"
      "/usr/bin"
      "/bin"
    ]
  );
  args = [
    (lib.getExe cfg.package)
    "serve"
    "--addr"
    addr
  ];
in
{
  options.services.graphvim = {
    enable = lib.mkEnableOption "graphvim PR review daemon";
    package = lib.mkOption {
      type = lib.types.package;
      default = packages.${pkgs.stdenv.hostPlatform.system}.graphvim;
      defaultText = lib.literalExpression "graphvim.packages.\${pkgs.stdenv.hostPlatform.system}.graphvim";
      description = "graphvim package to use.";
    };
    port = lib.mkOption {
      type = lib.types.port;
      default = 4222;
      description = "Loopback port the daemon listens on.";
    };
    installSkill = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Install the pr-review-doc agent skill into ~/.claude/skills.";
    };
    agentPackages = lib.mkOption {
      type = lib.types.listOf lib.types.package;
      default = [ ];
      example = lib.literalExpression "[ pkgs.claude-agent-acp pkgs.codex-acp ]";
      description = ''
        The agent chat's harnesses (ACP agents), put first on the daemon's
        PATH: the commands of settings.agents.harnesses, by default
        claude-agent-acp, codex-acp and cursor-agent. They sign in as their
        CLIs do.
      '';
    };
    settings = lib.mkOption {
      type = json.type;
      default = { };
      example = lib.literalExpression ''
        {
          keys.review."review.toggleReviewed" = [ "X" ];
          keys.inbox."inbox.help" = [ "g?" ];
          files = [ { match = "\\.lock$"; reviewed = true; } ];
          repos."acme/*".files = [ { match = "^vendor/"; } ];
        }
      '';
      description = ''
        The config file, written to $XDG_CONFIG_HOME/graphvim/config.json
        when not empty. keys sets the pages' keys, files and repos the files
        a PR's page starts folded, agents the chat's harnesses (see the
        README).
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    home.packages = [ cfg.package ];

    home.sessionVariables = lib.mkIf (cfg.port != 4222) { GRAPHVIM_ADDR = addr; };

    xdg.configFile."graphvim/config.json" = lib.mkIf (cfg.settings != { }) {
      source = json.generate "graphvim-config.json" cfg.settings;
    };

    home.file.".claude/skills/pr-review-doc/SKILL.md" = lib.mkIf cfg.installSkill {
      source = "${cfg.package}/share/graphvim/skills/pr-review-doc/SKILL.md";
    };

    systemd.user.services.graphvim = lib.mkIf pkgs.stdenv.hostPlatform.isLinux {
      Unit.Description = "graphvim PR review daemon";
      Service = {
        ExecStart = lib.escapeShellArgs args;
        Environment = [ "PATH=${servicePath}" ];
        Restart = "always";
        RestartSec = 5;
      };
      Install.WantedBy = [ "default.target" ];
    };

    launchd.agents.graphvim = lib.mkIf pkgs.stdenv.hostPlatform.isDarwin {
      enable = true;
      config = {
        ProgramArguments = args;
        EnvironmentVariables.PATH = servicePath;
        KeepAlive = true;
        RunAtLoad = true;
        ThrottleInterval = 5;
        ProcessType = "Background";
        StandardOutPath = "${config.home.homeDirectory}/Library/Logs/graphvim.log";
        StandardErrorPath = "${config.home.homeDirectory}/Library/Logs/graphvim.error.log";
      };
    };
  };
}
