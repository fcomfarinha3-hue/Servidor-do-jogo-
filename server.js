const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');

const app = express();
app.use(cors());

const servidor = http.createServer(app);
const io = socketIo(servidor, {
  cors: {
    origin: "*"
  }
});

io.on('connection', (socket) => {
  console.log('Jogador conectado:', socket.id);

  socket.on('movimento', (dados) => {
    socket.broadcast.emit('movimento', dados);
  });

  socket.on('atacar', (dados) => {
    socket.broadcast.emit('atacar', dados);
  });

  socket.on('disconnect', () => {
    console.log('Jogador desconectado:', socket.id);
  });
});

const PORTA = process.env.PORT || 3000;
servidor.listen(PORTA, () => {
  console.log(`Servidor rodando na porta ${PORTA}`);
});
