import { cn } from "@/lib/utils";

export function WordClampedText({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  return (
    <span className={cn("line-clamp-2", className)} title={children}>
      {children.split(/(\s+)/u).map((part, index) =>
        /^\s+$/u.test(part) ? part : (
          // An atomic inline box keeps the browser's ellipsis between words.
          <span key={index} className="inline-block whitespace-nowrap">
            {part}
          </span>
        ),
      )}
    </span>
  );
}
