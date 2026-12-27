import { BRAND, brandMarkStencilPath } from "@t3tools/shared/branding";
import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

// bots: BotDeck's mark. The name stays so upstream's callers merge untouched.
export function T3Wordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 40 / 42;
  return (
    <Svg
      accessibilityLabel={BRAND.name}
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="12 11 40 42"
    >
      <ThemedPath
        d={brandMarkStencilPath()}
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
        fillRule="evenodd"
      />
    </Svg>
  );
}
