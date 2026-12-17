import { View, div } from "gpui-kit";

// Holds the frames work-preview writes: Herdr reloads a mod whose own folder changes, so they live here. Draws nothing.
export default class Frames extends View {
  render() { return div(); }
}
