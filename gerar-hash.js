const bcrypt = require ("bcrypt");

async function gerarSenha() {
    const hash = await bcrypt.hash("4726", 10);
    console.log(hash);
}

gerarSenha();