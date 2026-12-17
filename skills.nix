{ config, lib, ... }:

# every folder in home/skills, linked into each AI tool beside the skills the tool put there itself
let
  source = "${config.home.homeDirectory}/.dotfiles/home/skills";
  skills = lib.attrNames (lib.filterAttrs (_: type: type == "directory") (builtins.readDir ./home/skills));
  tools = [
    ".claude/skills"
    ".agents/skills"
    ".pi/agent/skills"
    ".config/opencode/skills"
    ".gemini/skills"
    ".gemini/config/skills"
  ];
in
{
  home.file = lib.listToAttrs (lib.concatMap (tool: map (skill: {
    name = "${tool}/${skill}";
    value = {
      source = config.lib.file.mkOutOfStoreSymlink "${source}/${skill}";
      force = true;
    };
  }) skills) tools);
}
