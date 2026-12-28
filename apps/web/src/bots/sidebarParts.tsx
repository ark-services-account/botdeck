import { useSidebarMobile } from "../components/ui/sidebar";
import { cn } from "../lib/utils";

export function useCloseMobileSidebar() {
  const { isMobile, setOpenMobile } = useSidebarMobile();
  return () => {
    if (isMobile) setOpenMobile(false);
  };
}

export function TwoLines({
  title,
  line,
  strong,
}: {
  title: string;
  line: string;
  strong: boolean;
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-sm leading-tight text-sidebar-foreground">{title}</span>
      <span
        className={cn(
          "truncate text-xs leading-tight",
          strong ? "font-medium text-sidebar-foreground" : "font-normal",
        )}
      >
        {line}
      </span>
    </span>
  );
}
