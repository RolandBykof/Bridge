'use strict';
// Puhetesti: yksi yhteinen puhehuone (enintään 8 henkeä) ilman pöytäkoodeja
// ja pelejä. Sillä testataan, muodostuvatko puheyhteydet käyttäjien verkoissa
// (ks. puhe.html, vaihe 0). Oma nimiavaruus /puhetesti, sivu /puhetesti/.
//
//   require('./puhetesti/socket').attach(io);

const { attachVoice, leaveVoice } = require('../korttipelit/puhe.js');
const { cleanName } = require('../korttipelit/poydat.js');

const MAX_PEOPLE = 8;

function attach(io, options = {}) {
    const nsp = io.of(options.namespace || '/puhetesti');
    const members = new Map();   // socketId -> { socketId, name }
    const log = options.log !== undefined ? options.log : (line) => console.log(`Puhetesti: ${line}`);

    function peersOf(socket) {
        return [...members.values()].filter(m => m.socketId !== socket.id);
    }

    function broadcastMembers() {
        const list = [...members.values()].map(m => ({ id: m.socketId, name: m.name }));
        for (const m of members.values()) {
            nsp.to(m.socketId).emit('test-members', { members: list, max: MAX_PEOPLE });
        }
    }

    nsp.on('connection', (socket) => {
        attachVoice(nsp, socket, {
            peersOf,
            selfOf: s => members.get(s.id) || null,
            log
        });

        socket.on('test-join', (data) => {
            if (members.has(socket.id)) return;
            const name = cleanName(data && data.name);
            if (!name) {
                socket.emit('test-error', { code: 'name', text: 'Enter your name.' });
                return;
            }
            if (members.size >= MAX_PEOPLE) {
                socket.emit('test-error', {
                    code: 'full', text: `The voice test is full (${MAX_PEOPLE}/${MAX_PEOPLE}). Try again later.`
                });
                return;
            }
            if ([...members.values()].some(m => m.name.toLowerCase() === name.toLowerCase())) {
                socket.emit('test-error', {
                    code: 'name-taken', text: `The name ${name} is already in use in the test. Choose another name.`
                });
                return;
            }
            members.set(socket.id, { socketId: socket.id, name });
            socket.emit('test-joined', { id: socket.id, name, max: MAX_PEOPLE });
            broadcastMembers();
        });

        function leave() {
            if (!members.has(socket.id)) return;
            leaveVoice(nsp, socket, peersOf(socket));
            members.delete(socket.id);
            broadcastMembers();
        }

        socket.on('test-leave', () => {
            leave();
            socket.emit('test-left');
        });
        socket.on('disconnect', leave);
    });

    return { namespace: nsp, members };
}

module.exports = { attach, MAX_PEOPLE };
