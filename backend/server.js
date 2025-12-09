const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));

// Serve HTML files
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, '../public/index.html'));
});

app.get('/dashboard.html', (req, res) => {
    res.sendFile(path.join(__dirname, '../public/dashboard.html'));
});

app.get('/call.html', (req, res) => {
    res.sendFile(path.join(__dirname, '../public/call.html'));
});

// "База данных" в памяти
const users = new Map();
const sockets = new Map();
let userIdCounter = 1;

const JWT_SECRET = 'super-secret-jwt-key-for-video-chat-app-2024';

// Регистрация
app.post('/api/register', async (req, res) => {
    try {
        const { username, password } = req.body;
        
        if (users.has(username)) {
            return res.status(400).json({ error: 'Пользователь уже существует' });
        }
        
        if (!username || username.length < 3) {
            return res.status(400).json({ error: 'Имя пользователя должно быть минимум 3 символа' });
        }
        
        if (!password || password.length < 4) {
            return res.status(400).json({ error: 'Пароль должен быть минимум 4 символа' });
        }
        
        const hashedPassword = await bcrypt.hash(password, 10);
        const userId = userIdCounter++;
        
        users.set(username, {
            id: userId,
            password: hashedPassword,
            username,
            online: false
        });
        
        const token = jwt.sign({ userId, username }, JWT_SECRET, { expiresIn: '7d' });
        
        res.json({ 
            success: true, 
            token, 
            user: { id: userId, username } 
        });
        
        console.log(`✅ Зарегистрирован новый пользователь: ${username}`);
    } catch (error) {
        console.error('❌ Ошибка регистрации:', error);
        res.status(500).json({ error: 'Ошибка регистрации' });
    }
});

// Вход
app.post('/api/login', async (req, res) => {
    try {
        const { username, password } = req.body;
        
        const userData = users.get(username);
        if (!userData) {
            return res.status(401).json({ error: 'Неверное имя пользователя или пароль' });
        }
        
        const validPassword = await bcrypt.compare(password, userData.password);
        if (!validPassword) {
            return res.status(401).json({ error: 'Неверное имя пользователя или пароль' });
        }
        
        const token = jwt.sign({ 
            userId: userData.id, 
            username 
        }, JWT_SECRET, { expiresIn: '7d' });
        
        res.json({ 
            success: true, 
            token, 
            user: { id: userData.id, username } 
        });
        
        console.log(`✅ Пользователь вошел: ${username}`);
    } catch (error) {
        console.error('❌ Ошибка входа:', error);
        res.status(500).json({ error: 'Ошибка входа' });
    }
});

// Получение списка пользователей
app.get('/api/users', (req, res) => {
    const token = req.headers.authorization?.split(' ')[1];
    
    try {
        if (!token) throw new Error('No token');
        const decoded = jwt.verify(token, JWT_SECRET);
        
        const userList = Array.from(users.values())
            .filter(user => user.username !== decoded.username)
            .map(user => ({
                id: user.id,
                username: user.username,
                online: user.online
            }));
        
        res.json(userList);
    } catch (error) {
        console.error('❌ Ошибка аутентификации:', error);
        res.status(401).json({ error: 'Не авторизован' });
    }
});

// STUN серверы для WebRTC
app.get('/api/ice-servers', (req, res) => {
    res.json({
        iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
            { urls: 'stun:stun2.l.google.com:19302' },
            { urls: 'stun:stun3.l.google.com:19302' },
            { urls: 'stun:stun4.l.google.com:19302' }
        ]
    });
});

// WebSocket логика
io.on('connection', (socket) => {
    console.log('🔌 Новое подключение:', socket.id);
    
    // Авторизация через WebSocket
    socket.on('authenticate', (token) => {
        try {
            const decoded = jwt.verify(token, JWT_SECRET);
            const user = users.get(decoded.username);
            
            if (user) {
                user.online = true;
                sockets.set(user.id, socket.id);
                socket.userId = user.id;
                socket.username = user.username;
                
                console.log(`✅ Пользователь ${user.username} авторизован через WebSocket`);
                
                // Оповещаем всех о новом онлайн пользователе
                io.emit('user-status-changed', {
                    userId: user.id,
                    username: user.username,
                    online: true
                });
                
                // Отправляем текущий список онлайн пользователей
                const onlineUsers = Array.from(users.values())
                    .filter(u => u.online && u.id !== user.id)
                    .map(u => ({ id: u.id, username: u.username }));
                
                socket.emit('online-users', onlineUsers);
            }
        } catch (error) {
            console.log('❌ Ошибка аутентификации WebSocket:', error);
        }
    });
    
    // Инициирование звонка
    socket.on('call-user', (data) => {
        const { targetUserId, offer } = data;
        const targetSocketId = sockets.get(parseInt(targetUserId));
        
        if (targetSocketId) {
            console.log(`📞 Звонок от ${socket.username} к пользователю ${targetUserId}`);
            io.to(targetSocketId).emit('incoming-call', {
                from: socket.userId,
                fromUsername: socket.username,
                offer: offer
            });
        } else {
            console.log(`❌ Пользователь ${targetUserId} не в сети`);
            socket.emit('user-offline', { targetUserId });
        }
    });
    
    // Принятие звонка
    socket.on('accept-call', (data) => {
        const { to, answer } = data;
        const targetSocketId = sockets.get(parseInt(to));
        
        if (targetSocketId) {
            console.log(`✅ Звонок принят пользователем ${socket.username}`);
            io.to(targetSocketId).emit('call-accepted', {
                from: socket.userId,
                answer: answer
            });
        }
    });
    
    // Отклонение звонка
    socket.on('reject-call', (data) => {
        const { to } = data;
        const targetSocketId = sockets.get(parseInt(to));
        
        if (targetSocketId) {
            console.log(`❌ Звонок отклонен пользователем ${socket.username}`);
            io.to(targetSocketId).emit('call-rejected', {
                from: socket.userId
            });
        }
    });
    
    // Обмен ICE кандидатами
    socket.on('ice-candidate', (data) => {
        const { targetUserId, candidate } = data;
        const targetSocketId = sockets.get(parseInt(targetUserId));
        
        if (targetSocketId) {
            io.to(targetSocketId).emit('ice-candidate', {
                from: socket.userId,
                candidate: candidate
            });
        }
    });
    
    // Завершение звонка
    socket.on('end-call', (data) => {
        const { targetUserId } = data;
        const targetSocketId = sockets.get(parseInt(targetUserId));
        
        if (targetSocketId) {
            console.log(`📞 Звонок завершен пользователем ${socket.username}`);
            io.to(targetSocketId).emit('call-ended', {
                from: socket.userId
            });
        }
    });
    
    // Отключение пользователя
    socket.on('disconnect', () => {
        if (socket.userId) {
            const user = Array.from(users.values()).find(u => u.id === socket.userId);
            if (user) {
                user.online = false;
                sockets.delete(socket.userId);
                
                // Оповещаем всех об отключении
                io.emit('user-status-changed', {
                    userId: user.id,
                    username: user.username,
                    online: false
                });
                
                console.log(`🔌 Пользователь ${user.username} отключился`);
            }
        }
    });
});

const PORT = 3000;
server.listen(PORT, () => {
    console.log(`🚀 Сервер запущен на http://localhost:${PORT}`);
    console.log(`🌐 WebSocket сервер готов на ws://localhost:${PORT}`);
    console.log('\n📋 Инструкция:');
    console.log('1. Откройте http://localhost:3000 в двух разных браузерах');
    console.log('2. Зарегистрируйте двух пользователей');
    console.log('3. Войдите под обоими пользователями');
    console.log('4. Нажмите "Позвонить" в одном браузере');
    console.log('5. Примите звонок в другом браузере');
});