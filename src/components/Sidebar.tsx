import { useMemo, useState, type CSSProperties } from 'react';
import { Button, ScrollArea, SearchField, Sidebar as GlisseSidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger } from 'glisse';
import { Upload } from 'lucide-react';
import { matchesSceneSearch } from '@/lib/sceneSearch';
import { type LoadOptions } from '@/components/SceneUploader';

export interface SceneModelItem {
  name: string;
  url: string;
  format?: LoadOptions['format'];
}

export interface SidebarProps {
  models?: SceneModelItem[];
  activeId?: string;
  onSelectModel: (name: string) => void;
  onUpload: () => void;
  isOpen: boolean;
  setIsOpen: (isOpen: boolean) => void;
}

const sidebarStyle: CSSProperties & Record<`--${string}`, string> = {
  position: 'absolute',
  inset: 0,
  zIndex: 300,
  minHeight: 0,
  pointerEvents: 'none',
  '--lg-sidebar-width': '320px',
  '--lg-sidebar-inset': '16px',
};

export default function Sidebar({
  models = [],
  activeId,
  onSelectModel,
  onUpload,
  isOpen,
  setIsOpen,
}: SidebarProps) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const filteredModels = useMemo(
    () =>
      models
        .map((model, index) => ({ model, index }))
        .filter(({ model }) => matchesSceneSearch(model.name, query)),
    [models, query],
  );

  return (
    <SidebarProvider
      open={isOpen}
      onOpenChange={setIsOpen}
      shortcut={false}
      className="msv-sidebar"
      style={sidebarStyle}
    >
      <GlisseSidebar aria-label="Biblioteca de escenas" collapsible="offcanvas" value={activeId}>
        <SidebarHeader className="flex-row-reverse items-center gap-3">
          <SidebarTrigger
            aria-label={isOpen ? 'Cerrar panel de escenas' : 'Mostrar panel de escenas'}
            title={isOpen ? 'Cerrar panel' : 'Mostrar panel'}
          />
          <SearchField
            aria-label="Buscar escenas"
            placeholder="Buscar escenas…"
            size="lg"
            className="min-w-0 flex-1"
            value={search}
            onValueChange={setSearch}
          />
        </SidebarHeader>

        <ScrollArea bar={72} foot={76}>
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupLabel>Escenas</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {filteredModels.map(({ model, index }) => {
                    const isActive = activeId === model.url;
                    return (
                      <SidebarMenuItem key={model.url}>
                        <SidebarMenuButton
                          value={model.url}
                          isActive={isActive}
                          size="lg"
                          className="!rounded-[22px]"
                          onClick={() => onSelectModel(model.name)}
                        >
                          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[color:var(--lg-within)] text-[10px] font-semibold tabular-nums text-[color:var(--lg-muted)]">
                            {String(index + 1).padStart(2, '0')}
                          </span>
                          <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                            <span className="min-w-0">
                              <span className="block truncate text-[13px] font-medium">{model.name}</span>
                              <span className="mt-0.5 block text-[10px] font-medium uppercase tracking-wider text-[color:var(--lg-muted)]">
                                Splat
                              </span>
                            </span>
                            <span
                              aria-hidden="true"
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${isActive ? 'bg-[color:var(--lg-fill)]' : 'bg-[color:var(--lg-within)]'}`}
                            />
                          </span>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
                {query && filteredModels.length === 0 && (
                  <p className="px-3 py-6 text-center text-sm text-[color:var(--lg-muted)]">
                    Ninguna escena coincide
                  </p>
                )}
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
        </ScrollArea>

        <SidebarFooter>
          <Button
            icon={<Upload className="h-4 w-4" />}
            size="lg"
            className="!h-11 w-full justify-center"
            onClick={onUpload}
          >
            Cargar escena
          </Button>
        </SidebarFooter>
      </GlisseSidebar>
    </SidebarProvider>
  );
}
