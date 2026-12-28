import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { supabase } from "@/integrations/supabase/client";
import { getStudentScopeFilter } from "@/lib/student-scope";
import { cn } from "@/lib/utils";

export function AthletePicker({
  value,
  onChange,
  empty = "Escolher atleta",
}: {
  value: string;
  /** Texto sem ninguém escolhido. */
  empty?: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  // Mesma lista (e mesmo cache) do seletor das planilhas.
  const { data: students = [], isLoading } = useQuery({
    queryKey: ["students-list"],
    queryFn: async () => {
      const { data: userData } = await supabase.auth.getUser();
      const userId = userData.user?.id;
      if (!userId) return [];
      const { data, error } = await supabase
        .from("students")
        .select("id, full_name")
        .or(await getStudentScopeFilter(userId))
        .order("full_name");
      if (error) throw error;
      return data;
    },
  });
  const selected = students.find((s) => s.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label="Escolher atleta"
          className="w-full justify-between font-normal sm:w-72"
        >
          <span className="flex min-w-0 items-center gap-2">
            <Users className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate">
              {selected?.full_name ?? (isLoading ? "Carregando…" : empty)}
            </span>
          </span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(92vw,320px)] p-0">
        <Command>
          <CommandInput placeholder="Buscar atleta…" />
          <CommandList>
            <CommandEmpty>Nenhum atleta encontrado.</CommandEmpty>
            <CommandGroup>
              {students.map((s) => (
                <CommandItem
                  key={s.id}
                  value={`${s.full_name} ${s.id}`}
                  onSelect={() => {
                    onChange(s.id);
                    setOpen(false);
                  }}
                >
                  <Check className={cn("size-4", value === s.id ? "opacity-100" : "opacity-0")} />
                  <span className="truncate">{s.full_name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
