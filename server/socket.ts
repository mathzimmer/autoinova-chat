import { Server as HttpServer } from "http";
import { Server as SocketIOServer } from "socket.io";

let io: SocketIOServer | null = null;

export function initSocketIO(httpServer: HttpServer) {
  // CORS restrito: apenas o domínio do CRM (+ localhost em dev)
  const allowedOrigins = [
    process.env.PUBLIC_APP_URL || "https://autoinovacrm.com.br",
    ...(process.env.NODE_ENV !== "production" ? ["http://localhost:3000", "http://localhost:5173"] : []),
  ];

  io = new SocketIOServer(httpServer, {
    cors: { origin: allowedOrigins, methods: ["GET", "POST"], credentials: true },
    path: "/api/socket.io",
    transports: ["websocket", "polling"],
  });

  // Autenticação no handshake: valida o cookie de sessão (mesmo mecanismo do tRPC).
  // Sem isso, qualquer navegador poderia entrar nas salas e ler mensagens de clientes.
  io.use(async (socket, next) => {
    try {
      const { sdk } = await import("./_core/sdk");
      const fakeReq = { headers: { cookie: socket.handshake.headers.cookie || "" } } as any;
      const user = await sdk.authenticateRequest(fakeReq);
      if (!user) return next(new Error("unauthorized"));
      // Verifica se membro da equipe ainda está ativo (revoga acesso de ex-vendedor)
      if (user.openId && user.openId.startsWith("team_member_")) {
        const tmId = parseInt(user.openId.replace("team_member_", ""), 10);
        if (tmId) {
          const { getTeamMemberById } = await import("./db");
          const member = await getTeamMemberById(tmId);
          if (!member || (member as any).status !== "ativo") {
            return next(new Error("unauthorized"));
          }
          (socket.data as any).teamMemberId = member.id;
          (socket.data as any).cargo = member.cargo;
        }
      }
      (socket.data as any).userId = user.id;
      next();
    } catch {
      next(new Error("unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const uid = (socket.data as any).userId;
    if (uid) socket.join(`user:${uid}`);
    console.log(`[Socket] Client connected: ${socket.id} (user=${uid ?? "?"})`);

    // Join a conversation room (valida escopo para vendedores)
    socket.on("join_conversation", async (conversationId: number) => {
      try {
        const cargo = (socket.data as any).cargo as string | undefined;
        const tmId = (socket.data as any).teamMemberId as number | undefined;
        if (cargo === "vendedor" && tmId) {
          const { getConversationById, allowedInboxSourcesForMember } = await import("./db");
          const { conversationSourceValue } = await import("./routers/_helpers");
          const conv = await getConversationById(conversationId);
          if (!conv) return;
          const allowed = await allowedInboxSourcesForMember(tmId);
          const src = conversationSourceValue(conv as any);
          if (!allowed.includes(src) && conv.assignedTo !== tmId) return;
        }
        socket.join(`conversation:${conversationId}`);
      } catch {
        /* ignore invalid room */
      }
    });

    // Leave a conversation room
    socket.on("leave_conversation", (conversationId: number) => {
      socket.leave(`conversation:${conversationId}`);
    });

    // Join the inbox room (vendedor entra apenas nas salas das instâncias dele)
    socket.on("join_inbox", async () => {
      try {
        const cargo = (socket.data as any).cargo as string | undefined;
        const tmId = (socket.data as any).teamMemberId as number | undefined;
        if (cargo === "vendedor" && tmId) {
          const { allowedInboxSourcesForMember } = await import("./db");
          const allowed = await allowedInboxSourcesForMember(tmId);
          for (const src of allowed) socket.join(`inbox:${src}`);
          socket.join(`inbox:assignee:${tmId}`);
          return;
        }
        socket.join("inbox");
      } catch {
        /* ignore */
      }
    });

    // Typing indicator
    socket.on("typing", (data: { conversationId: number; isTyping: boolean; senderName: string }) => {
      socket.to(`conversation:${data.conversationId}`).emit("typing", data);
    });

    socket.on("disconnect", () => {
      console.log(`[Socket] Client disconnected: ${socket.id}`);
    });
  });

  return io;
}

export function getIO(): SocketIOServer {
  if (!io) throw new Error("Socket.IO not initialized");
  return io;
}

// Helper: emite para sala global "inbox" (admins/gerentes) + sala da instância/vendedor
async function emitToScopedInbox(conversationId: number, event: string, payload: unknown) {
  if (!io) return;
  io.to("inbox").emit(event, payload);
  try {
    const { getConversationById } = await import("./db");
    const { conversationSourceValue } = await import("./routers/_helpers");
    const conv = await getConversationById(conversationId);
    if (conv) {
      const src = conversationSourceValue(conv as any);
      io.to(`inbox:${src}`).emit(event, payload);
      if (conv.assignedTo) {
        io.to(`inbox:assignee:${conv.assignedTo}`).emit(event, payload);
      }
    }
  } catch {
    /* best-effort */
  }
}

// Emit events
export function emitNewMessage(conversationId: number, message: unknown) {
  if (!io) return;
  io.to(`conversation:${conversationId}`).emit("new_message", message);
  void emitToScopedInbox(conversationId, "conversation_updated", { conversationId, message });
}

export function emitConversationUpdate(conversationId: number, data: unknown) {
  if (!io) return;
  io.to(`conversation:${conversationId}`).emit("conversation_updated", data);
  void emitToScopedInbox(conversationId, "conversation_updated", { conversationId, ...(data as object) });
}

export function emitMessageStatusUpdate(
  conversationId: number,
  data: { messageId?: number; externalId: string; status: string; deliveryError?: string | null },
) {
  if (!io) return;
  io.to(`conversation:${conversationId}`).emit("message_status", { conversationId, ...data });
}

export function emitNotification(userId: number | null | undefined, notification: unknown) {
  if (!io) return;
  if (userId) {
    io.to(`user:${userId}`).emit("new_notification", notification);
  } else {
    io.to("inbox").emit("new_notification", notification);
  }
}

export function emitTypingIndicator(conversationId: number, isTyping: boolean, senderName: string) {
  if (!io) return;
  io.to(`conversation:${conversationId}`).emit("typing", { conversationId, isTyping, senderName });
}
