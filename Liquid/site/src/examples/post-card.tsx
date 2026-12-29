import { useState } from "react";
import { Button, Dialog, Menu } from "glisse";

const HeartIcon = ({ liked }: { liked: boolean }) => (
  <svg viewBox="0 0 24 24" fill={liked ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20.8 8.7c0 4.1-8.8 10-8.8 10s-8.8-5.9-8.8-10A4.7 4.7 0 0 1 12 6.2a4.7 4.7 0 0 1 8.8 2.5Z" />
  </svg>
);

const CommentIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 8.6 8.6 0 0 1-3.6-.8L4 20l1.2-3.5A7.2 7.2 0 0 1 4 12c0-4.1 3.6-7.5 8-7.5s8 3.1 8 7Z" />
  </svg>
);

const ShareIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 16V4m0 0L7.5 8.5M12 4l4.5 4.5" />
    <path d="M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6" />
  </svg>
);

const BookmarkIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 4.8A1.8 1.8 0 0 1 7.8 3h8.4A1.8 1.8 0 0 1 18 4.8V21l-6-4-6 4V4.8Z" />
  </svg>
);

const PinIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z" />
    <circle cx="12" cy="10" r="2.5" />
  </svg>
);

export default function Example() {
  const [liked, setLiked] = useState(false);
  const [saved, setSaved] = useState(false);
  const [likes, setLikes] = useState(128);
  const [caption, setCaption] = useState("Una tarde increíble descubriendo este rincón de la ciudad. 🌿\n¿Quién se apunta para la próxima?");
  const [draft, setDraft] = useState(caption);
  const [editing, setEditing] = useState(false);
  const [archived, setArchived] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [notice, setNotice] = useState("");

  const toggleLike = () => {
    setLiked((current) => !current);
    setLikes((current) => current + (liked ? -1 : 1));
  };

  if (deleted) {
    return <Button onClick={() => setDeleted(false)}>Restaurar publicación de ejemplo</Button>;
  }

  return (
    <>
      <article
        aria-label="Publicación de Valeria Torres"
        style={{
          width: "min(100%, 440px)",
          margin: "0 auto",
          padding: "16px 16px 20px",
          color: "var(--lg-foreground)",
          fontFamily: "inherit",
        }}
      >
        <header style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div
            aria-hidden="true"
            style={{
              display: "grid",
              width: 40,
              height: 40,
              flex: "none",
              placeItems: "center",
              borderRadius: "50%",
              background: "linear-gradient(145deg, #f7b267, #bd5c72 55%, #514a8b)",
              color: "white",
              fontSize: 13,
              fontWeight: 700,
            }}
          >
            VT
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 14, fontWeight: 650 }}>Valeria Torres <span aria-label="Verificada" style={{ color: "var(--lg-fill)" }}>●</span></div>
            <div style={{ marginTop: 3, color: "var(--lg-muted)", fontSize: 12 }}>@valet en · hace 2 h</div>
          </div>
          <Menu
            aria-label="Opciones de la publicación"
            items={[
              {
                label: "Editar publicación",
                onSelect: () => {
                  setDraft(caption);
                  setEditing(true);
                  setNotice("");
                },
              },
              {
                label: archived ? "Mostrar en el perfil" : "Archivar",
                onSelect: () => {
                  setArchived((current) => !current);
                  setNotice(archived ? "La publicación volvió al perfil." : "La publicación se archivó.");
                },
              },
              "separator",
              { label: "Eliminar publicación", destructive: true, onSelect: () => setDeleteOpen(true) },
            ]}
          />
        </header>

        {archived && (
          <p role="status" style={{ margin: "12px 0 0", color: "var(--lg-muted)", fontSize: 12 }}>
            Publicación archivada · solo visible para ti
          </p>
        )}

        {editing ? (
          <div style={{ display: "grid", gap: 8, marginTop: 14 }}>
            <textarea
              aria-label="Editar texto de la publicación"
              autoFocus
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={3}
              style={{ width: "100%", boxSizing: "border-box", resize: "vertical", padding: 10, border: "1px solid rgb(255 255 255 / 0.2)", borderRadius: 14, background: "var(--lg-within)", color: "var(--lg-foreground)", font: "inherit" }}
            />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button size="sm" onClick={() => setEditing(false)}>Cancelar</Button>
              <Button size="sm" variant="filled" onClick={() => { setCaption(draft); setEditing(false); setNotice("Cambios guardados en la vista previa."); }}>Guardar</Button>
            </div>
          </div>
        ) : (
          <p style={{ margin: "14px 4px 12px", fontSize: 14, lineHeight: 1.55, whiteSpace: "pre-wrap" }}>{caption}</p>
        )}

        <svg
          role="img"
          aria-label="Paisaje verde al atardecer desde un mirador"
          viewBox="0 0 800 450"
          preserveAspectRatio="xMidYMid slice"
          style={{ display: "block", width: "100%", aspectRatio: "16 / 9", borderRadius: 20, border: "1px solid rgb(255 255 255 / 0.12)" }}
        >
          <defs>
            <linearGradient id="post-sky" x2="0" y2="1">
              <stop stopColor="#374b76" />
              <stop offset=".58" stopColor="#e19578" />
              <stop offset="1" stopColor="#f2c78f" />
            </linearGradient>
            <linearGradient id="post-hill" x2="0" y2="1">
              <stop stopColor="#537a59" />
              <stop offset="1" stopColor="#182d32" />
            </linearGradient>
          </defs>
          <rect width="800" height="450" fill="url(#post-sky)" />
          <circle cx="594" cy="151" r="55" fill="#ffe3a6" opacity=".88" />
          <path d="M0 276 142 182l130 113 145-148 174 145 107-100 102 87v171H0Z" fill="#4f6461" opacity=".8" />
          <path d="m0 328 170-110 138 106 160-106 171 119 100-72 61 45v145H0Z" fill="url(#post-hill)" />
          <path d="M0 368q180-84 350 8t450-5v79H0Z" fill="#1b3831" />
        </svg>

        <Button
          size="sm"
          icon={<PinIcon />}
          tint="var(--lg-fill)"
          aria-label="Ver Mirador del Valle en el mapa"
          style={{ marginTop: 12 }}
        >
          Mirador del Valle · Ver en mapa
        </Button>

        <footer style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 14 }}>
          <Button
            icon={<HeartIcon liked={liked} />}
            size="md"
            tint={liked ? "#ff7185" : undefined}
            onClick={toggleLike}
            aria-label={liked ? "Quitar me gusta" : "Me gusta"}
            aria-pressed={liked}
          >
            {likes}
          </Button>
          <Button icon={<CommentIcon />} size="md" aria-label="Comentarios">8</Button>
          <Button icon={<ShareIcon />} size="md" aria-label="Compartir" />
          <Button
            icon={<BookmarkIcon />}
            size="md"
            tint={saved ? "var(--lg-fill)" : undefined}
            style={{ marginLeft: "auto" }}
            aria-label={saved ? "Quitar de guardados" : "Guardar"}
            aria-pressed={saved}
            onClick={() => setSaved((current) => !current)}
          />
        </footer>
        {notice && <p role="status" style={{ margin: "10px 2px 0", color: "var(--lg-muted)", fontSize: 12 }}>{notice}</p>}
      </article>
      <Dialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="¿Eliminar publicación?"
        description="Se eliminará de la vista previa. Puedes restaurarla para seguir probando."
        actions={
          <>
            <Button onClick={() => setDeleteOpen(false)}>Cancelar</Button>
            <Button destructive onClick={() => { setDeleteOpen(false); setDeleted(true); }}>Eliminar</Button>
          </>
        }
      />
    </>
  );
}
