module.exports = {
  apps: [
    {
      name: 'kunj090',
      script: 'nodemon',
      args: 'backend/index.js',
      watch: true,
      ignore_watch: ['node_modules', 'logs'],
      env: {
        NODE_ENV: 'development',
      },
      env_production: {
        NODE_ENV: 'production',
      },
    },
  ],
};
